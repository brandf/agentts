#!/usr/bin/env bun
/**
 * test-bra252 — daily queue feed workflow (BRA-252) §A–§D suite.
 *
 * §A inventory: workflow file exists, entry exported, README §1 row
 * + §1.17 section exist, support script exists, suite-inventory +
 * run.sh agree.
 * §B check gate: `agentts check` passes on daily-feed.ts.
 * §C pure units: every exported pure helper, driven directly —
 * parseQueue / parseGraph (valid + malformed + missing fields),
 * buildFeed (happy path, each refusal, conflictsWith from the
 * graph's edges, blocked/parked counted not fed, triageId mismatch,
 * zero-item queue, drift categories, idempotent rebuild), the
 * size-regression case (~1,200-issue fixture queue, summary stays
 * under the ~60KB trap cap), parsePublishSummary / publishErrorMessage
 * / feedPublishScript shape.
 * §D live CLI runs on direct: submitted + driven against scratch
 * trees (throwaway worker server on a random port; test events never
 * land on production port 18741). The graph fixture is built BY
 * HAND in this file — it does NOT depend on Worker C's output (the
 * pipeline connection is proven in the acceptance run, not here).
 * Cases: happy path, dry-run, each refusal path (missing queue,
 * unparsable queue, zero-item queue, missing graph, unparsable
 * graph, triageId mismatch, missing GOAL.md, cancelled run, no
 * owner), idempotent re-run, sentinel preservation, size regression.
 *
 * Run:
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-bra252.ts
 * (run.sh sets DQUICKTS when it runs this in tier 1.)
 *
 * Environment: DQUICKTS and TMPDIR must be set (run.sh sets
 * DQUICKTS when it runs this test; TMPDIR is set here when absent).
 * AGENTTS_WORKER_SERVER points at the throwaway test server before
 * any submit: a submit without it would notify the production
 * server. The §D outputs go to scratch paths, NEVER the real goal
 * hidden files.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import {
  buildDailyFeedReport,
  buildFeed,
  DAILY_FEED_KNOWN_LIMIT,
  feedPublishScript,
  parseGraph,
  parsePublishSummary,
  parseQueue,
  priorityNameToValue,
  publishErrorMessage,
  type DailyFeed,
  type DependencyGraph,
  type GoalOrder,
  type RankedQueue,
  type RankedQueueItem,
} from "../workflows/library/daily-feed";
import { parseGoalOrder } from "../workflows/library/triage";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const COPY_ROOT = path.resolve(ROOT, "..", "..");
const DAILY_FEED = path.join(ROOT, "workflows", "library", "daily-feed.ts");
const PUBLISH_SCRIPT = path.join(ROOT, "scripts", "daily-feed-publish.ts");
const WORKDIR = process.env.BRA252_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra252-"));
fs.mkdirSync(WORKDIR, { recursive: true });
fs.mkdirSync(path.join(WORKDIR, "tmp"), { recursive: true });
if (!process.env.TMPDIR) process.env.TMPDIR = path.join(WORKDIR, "tmp");
const STATE_DIR = path.join(WORKDIR, "state");
// Hermetic re-runs: the queue registry keeps run IDs forever, so a
// second run against the same state dir would fail every submit as
// "already queued". Wipe our own throwaway state dir at startup.
fs.rmSync(STATE_DIR, { recursive: true, force: true });
fs.mkdirSync(STATE_DIR, { recursive: true });
const PORT = 21000 + Math.floor(Math.random() * 8000);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
// Point this process's notifyEvent (and every CLI subprocess's) at
// the TEST server: the default port is the production server.
process.env.AGENTTS_WORKER_SERVER = SERVER_URL;

const BUN = "/opt/hatch-image/bin/bun";
/** The PM lead owns daily-feed runs (brief: owner is the PM lead). */
const PM_OWNER = "eea685c3-230e-4c26-a286-b7ea60687c70";

const FAILURES: string[] = [];
function fail(msg: string): void {
  console.log(`FAIL: ${msg}`);
  FAILURES.push(msg);
}
function ok(msg: string): void {
  console.log(msg);
}
function check(cond: boolean, msg: string): void {
  if (cond) ok(msg);
  else fail(msg);
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

let server: Subprocess | null = null;
/** Named generous finite server-up bound (BACKLOG 12740): the fixed
 * unnamed 10s deadline failed under drive load and the throw orphaned
 * the spawned worker. Expiry names the bound; the child is killed
 * before rethrow. */
const SERVER_UP_DEADLINE_MS = 120_000;
async function waitForServer(deadlineMs: number): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    try {
      const res = await fetch(`${SERVER_URL}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error("bra252 server did not come up within " + deadlineMs + "ms");
    await sleep(50);
  }
}
async function startServer(deadlineMs: number = SERVER_UP_DEADLINE_MS): Promise<void> {
  server = spawn([BUN, path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", STATE_DIR, "--port", String(PORT)], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env },
  });
  try {
    await waitForServer(deadlineMs);
  } catch (e) {
    await stopServer();
    throw e;
  }
}
async function stopServer(): Promise<void> {
  if (!server) return;
  const s = server;
  server = null;
  try {
    s.kill(9);
  } catch { /* already dead */ }
  await s.exited;
}

/** Drive one daily-feed input through the CLI (submit + queue run +
 * result) and return the parsed result JSON, or null on a CLI failure
 * (the failure is already recorded as a check). */
function driveRun(runId: string, input: unknown): Record<string, any> | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cli([
    "run", DAILY_FEED,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", STATE_DIR,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
  ]);
  check(sub.rc === 0, `SUBMIT OK: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT OK: submit prints RUN ${runId} (got ${JSON.stringify(sub.out.slice(0, 120))})`);
  if (sub.rc !== 0) return null;
  const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"]);
  check(drive.rc === 0, `DRIVE OK: queue run exits 0 for ${runId} (got ${drive.rc}: ${(drive.out + drive.err).slice(0, 300)})`);
  if (drive.rc !== 0) return null;
  const res = cli(["result", runId, "--state-dir", STATE_DIR]);
  check(res.rc === 0, `RESULT OK: result exits 0 for ${runId} (got ${res.rc}: ${(res.out + res.err).slice(0, 300)})`);
  if (res.rc !== 0) return null;
  try {
    return JSON.parse(res.out) as Record<string, any>;
  } catch {
    fail(`RESULT OK: result for ${runId} is not JSON (got ${JSON.stringify(res.out.slice(0, 200))})`);
    return null;
  }
}

function read(p: string): string | null {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
}
function readJson(p: string): Record<string, any> | null {
  const t = read(p);
  if (t === null) return null;
  try {
    return JSON.parse(t) as Record<string, any>;
  } catch {
    return null;
  }
}

/** Fixture GOAL.md, shaped like the real one (same markers, same
 * constructs: en-dash range, slash lists, multi-id chain items, a
 * done-marked item, trailing supporting / parallel-track / out-of-r2
 * sentences, a parallel-work map). Copied from the triage test —
 * the feed parses the same GOAL.md triage does. */
const FIXTURE_GOAL = `# Goal

- **r2 priority order (Nov 20, re-prioritized with the three-tier model):**
  1. BRA-156 close-out (done Nov 20) → 2. BRA-212 Quality-lead pilot (completes on the BRA-159 acceptance run) → 3. BRA-159 merge workflow (acceptance run in flight)
  → 4. BRA-211 attribution + \`owner\` → 5. BRA-216 lead workflows + BRA-210 triage → 6. BRA-160 dynamic scheduler + BRA-213 long-lived workers → 7. BRA-176 dispatch + BRA-178 GC
  → 8. BRA-157 speculative prediction (ongoing) → 9. BRA-167 doc workflow → 10. BRA-168 demo scenario (last, the showcase). Supporting fixes
  (BRA-154, BRA-134/135/136, BRA-163, BRA-177, BRA-148–153) fold in as
  they block or between big items. BRA-155 closes when the Quality lead
  verifies real items end to end. Parallel track: BRA-111 cutover +
  BRA-124 (lands on its own gate, not r2). Out of r2: BRA-50 (Phase 3,
  r3), BRA-161/169/170 (r3), BRA-51 (parked).
- **Standard library of workflows, greatly expanded** — more reusable workflows in the library.

## Parallel-work map (added Nov 19)

Disjoint areas that can run in parallel (one worker each):
- **Engine** — BRA-129 (\`packages/durablets/src/durablets.c\` + extractor).
- **Workflows/library** — BRA-211, BRA-210 (\`library/triage.ts\`), BRA-122, BRA-138 (\`plan-driven-work.ts\`).
- **Driver/server** — BRA-133 (\`src/agentts-worker.ts\` ingestEvent).

## Other section
`;

/** One ranked queue item. */
function qi(
  issueId: string,
  title: string,
  priority: string,
  bucket: RankedQueueItem["bucket"],
  codeArea: string,
  extra: Partial<RankedQueueItem> = {},
): RankedQueueItem {
  return {
    issueId,
    title,
    priority,
    bucket,
    dependencies: [],
    codeArea,
    files: [],
    blocks: [],
    decisionGated: false,
    notes: [],
    ...extra,
  };
}

/** The case-A queue (12 items, triage order): 8 ready + 2 gated +
 * 2 parked. Feed = the 10 ready/gated items in queue order.
 * Expected drift: unslotted BRA-155 + priority-vs-position
 * BRA-176, BRA-178, BRA-211 (4 entries). */
function caseAQueue(): RankedQueue {
  const items: RankedQueueItem[] = [
    qi("BRA-212", "Quality-lead pilot", "High", "ready", "Workflows/library"),
    qi("BRA-211", "attribution + owner", "Urgent", "ready", "Workflows/library", { blocks: ["BRA-160"] }),
    qi("BRA-210", "triage workflow", "High", "ready", "Workflows/library"),
    qi("BRA-216", "lead workflows library", "High", "ready", "Workflows/library"),
    qi("BRA-213", "long-lived workers", "Medium", "ready", "Driver/server", { dependencies: ["BRA-211"] }),
    qi("BRA-176", "dispatch", "High", "ready", "Workflows/library"),
    qi("BRA-178", "GC", "High", "ready", "Workflows/library"),
    qi("BRA-155", "parallel verification", "Urgent", "ready", "Workflows/library"),
    qi("BRA-167", "doc workflow", "Medium", "gated-but-speculable", "Workflows/library", { decisionGated: true }),
    qi("BRA-160", "dynamic scheduler", "High", "gated-but-speculable", "Scheduler", { dependencies: ["BRA-211"], decisionGated: true }),
    qi("BRA-50", "named routing", "Medium", "parked", "Driver/server"),
    qi("BRA-124", "briefing cutover", "Low", "parked", "Briefing/dogfood"),
  ];
  return {
    generatedAt: "2026-11-21T13:25:29.259Z",
    source: "linear:P-BRA-2 + GOAL.md",
    triageId: "BRA-210-live-2026-11-21",
    counts: { open: 12, ready: 8, gatedButSpeculable: 2, blocked: 0, parked: 2, duplicates: 0, wontFix: 0 },
    items,
  };
}

/** The case-A graph, built BY HAND in this file — it does NOT come
 * from Worker C's output. Nodes mirror the queue (rank = queue
 * index); edges are the fixture's own content: dependsOn/blocks
 * from the queue items' fields, plus a small hand-written conflict
 * set (the feed applies the graph's edges as given — it never
 * re-derives them). The edge list also carries traps the feed must
 * filter: a conflict naming a parked item (BRA-50), a conflict
 * naming an unknown id (BRA-999), and a self-conflict (BRA-212). */
function caseAGraph(queue: RankedQueue): DependencyGraph {
  const nodes = queue.items.map((item, i) => ({
    issueId: item.issueId,
    title: item.title,
    priority: item.priority,
    bucket: item.bucket,
    rank: i,
    codeArea: item.codeArea,
    decisionGated: item.decisionGated,
    dependencies: item.dependencies,
    blocks: item.blocks,
  }));
  const edges: DependencyGraph["edges"] = [
    { from: "BRA-213", to: "BRA-211", kind: "dependsOn" },
    { from: "BRA-160", to: "BRA-211", kind: "dependsOn" },
    { from: "BRA-211", to: "BRA-160", kind: "blocks" },
    { from: "BRA-212", to: "BRA-211", kind: "conflict" },
    { from: "BRA-211", to: "BRA-210", kind: "conflict" },
    { from: "BRA-216", to: "BRA-176", kind: "conflict" },
    { from: "BRA-178", to: "BRA-155", kind: "conflict" },
    { from: "BRA-167", to: "BRA-212", kind: "conflict" },
    { from: "BRA-212", to: "BRA-50", kind: "conflict" },
    { from: "BRA-212", to: "BRA-999", kind: "conflict" },
    { from: "BRA-212", to: "BRA-212", kind: "conflict" },
  ];
  return {
    generatedAt: "2026-11-21T13:30:00.000Z",
    source: { triageId: "BRA-210-live-2026-11-21", queuePath: "/tmp/queue.json", queueGeneratedAt: "2026-11-21T13:25:29.259Z" },
    counts: { nodes: nodes.length, edges: edges.length, ready: 8, gatedButSpeculable: 2, blocked: 0, parked: 2 },
    nodes,
    edges,
  };
}

/** Expected conflictsWith for the case-A feed, from the graph's
 * conflict edges (both directions, feed items only, rank order). */
const CASE_A_CONFLICTS: Record<string, string[]> = {
  "BRA-212": ["BRA-211", "BRA-167"],
  "BRA-211": ["BRA-212", "BRA-210"],
  "BRA-210": ["BRA-211"],
  "BRA-216": ["BRA-176"],
  "BRA-213": [],
  "BRA-176": ["BRA-216"],
  "BRA-178": ["BRA-155"],
  "BRA-155": ["BRA-178"],
  "BRA-167": ["BRA-212"],
  "BRA-160": [],
};

/** Build a §D case dir: fixture GOAL.md + queue/graph JSON + a
 * daily-feed run input. */
function buildCase(name: string, queue: RankedQueue, graph: DependencyGraph): {
  dir: string;
  goalDir: string;
  queuePath: string;
  graphPath: string;
  feedPath: string;
  datedFeedPath: string;
  input: Record<string, any>;
} {
  const dir = path.join(WORKDIR, "cases", name);
  fs.rmSync(dir, { recursive: true, force: true });
  const goalDir = path.join(dir, "goal");
  fs.mkdirSync(goalDir, { recursive: true });
  fs.writeFileSync(path.join(goalDir, "GOAL.md"), FIXTURE_GOAL);
  const queuePath = path.join(dir, "ranked-queue.json");
  const graphPath = path.join(dir, "dependency-graph.json");
  fs.writeFileSync(queuePath, JSON.stringify(queue, null, 2));
  fs.writeFileSync(graphPath, JSON.stringify(graph, null, 2));
  const feedPath = path.join(dir, "daily-feed.json");
  const datedFeedPath = path.join(dir, "daily-feed-2026-11-21.json");
  const input: Record<string, any> = {
    project: { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: STATE_DIR, roster: { pm: PM_OWNER, implementation: "3e85493f-f748-4bcd-bec6-94be9c25b282" }, thresholds: {} },
    run: {
      feedId: "BRA-252-" + name,
      queuePath,
      graphPath,
      goalPath: path.join(goalDir, "GOAL.md"),
      feedPath,
      datedFeedPath,
      bunPath: BUN,
    },
    launchedBy: "test-director",
    owner: PM_OWNER,
  };
  return { dir, goalDir, queuePath, graphPath, feedPath, datedFeedPath, input };
}

async function main(): Promise<number> {
  // Hostile: a forced 1ms bound must fail naming the bound and leave
  // no orphaned child (server === null after the kill-before-rethrow).
  {
    let hostileErr = "";
    try {
      await startServer(1);
    } catch (e) {
      hostileErr = String(e);
    }
    check(
      hostileErr.includes("within 1ms") && server === null,
      `SERVER-UP HOSTILE OK: forced 1ms bound fails naming the bound, no orphan (got ${JSON.stringify(hostileErr.slice(0, 120))}, server=${server === null ? "null" : "set"})`,
    );
  }
  await startServer();
  // Cross-shift: the real bound is finite and generous, and the server
  // is up after the hostile attempt carried through the same state dir.
  check(
    Number.isFinite(SERVER_UP_DEADLINE_MS) && SERVER_UP_DEADLINE_MS >= 120_000 && server !== null,
    `SERVER-UP CROSS-SHIFT OK: bound finite >=120s and server up after hostile attempt (bound=${SERVER_UP_DEADLINE_MS}ms)`,
  );
  try {
    // --------------------------------------------- §A inventory check
    console.log("\n=== §A inventory check ===");
    {
      check(fs.existsSync(DAILY_FEED), `INVENTORY OK: daily-feed.ts exists`);
      check(fs.existsSync(PUBLISH_SCRIPT), `INVENTORY OK: scripts/daily-feed-publish.ts exists`);
      const readme = read(path.join(ROOT, "workflows", "README.md")) ?? "";
      check(readme.includes("| daily-feed | `library/daily-feed.ts` | workflow | `publishDailyFeed` | check |"), `INVENTORY OK: README §1 row exists for daily-feed`);
      check(readme.includes("### 1.17 `library/daily-feed.ts`"), `INVENTORY OK: README §1.17 design note exists`);
      check(readme.includes("| `scripts/daily-feed-publish.ts` |"), `INVENTORY OK: README §5 support table lists the publish script`);
      const r = spawnSync(BUN, [path.join(ROOT, "scripts", "suite-inventory.ts"), "check"], {
        encoding: "utf8",
        cwd: ROOT,
        env: { ...process.env },
      });
      check(r.status === 0, `INVENTORY OK: suite-inventory check exits 0 (got ${r.status}: ${(r.stdout + r.stderr).slice(0, 200)})`);
      check(
        /inventory check passed: \d+ sections, run\.sh agrees/.test(r.stdout ?? ""),
        `INVENTORY OK: check prints the agreement line (got ${JSON.stringify((r.stdout ?? "").slice(0, 120))})`,
      );
    }

    // --------------------------------------------- §B agentts check
    console.log("\n=== §B agentts check ===");
    {
      const r = cli(["check", DAILY_FEED, "--state-dir", STATE_DIR]);
      check(r.rc === 0, `CHECK OK: agentts check exits 0 on daily-feed.ts (got ${r.rc}: ${(r.out + r.err).slice(0, 200)})`);
      check(r.out.includes("CHECK OK"), `CHECK OK: check prints CHECK OK (got ${JSON.stringify(r.out.slice(0, 160))})`);
      check(r.out.includes("publishDailyFeed(DailyFeedInput)"), `CHECK OK: entry is publishDailyFeed(DailyFeedInput) (got ${JSON.stringify(r.out.slice(0, 160))})`);
    }

    // --------------------------------------------- §C pure unit checks
    console.log("\n=== §C pure unit checks ===");
    {
      // priorityNameToValue.
      check(priorityNameToValue("Urgent") === 1, `PRIO OK: Urgent is 1`);
      check(priorityNameToValue("High") === 2, `PRIO OK: High is 2`);
      check(priorityNameToValue("Medium") === 3, `PRIO OK: Medium is 3`);
      check(priorityNameToValue("Low") === 4, `PRIO OK: Low is 4`);
      check(priorityNameToValue("None") === 5, `PRIO OK: None is 5`);
      check(priorityNameToValue("nonsense") === 5, `PRIO OK: unknown name sorts last (5)`);

      // parseQueue: valid + malformed.
      const queue = caseAQueue();
      const parsed = parseQueue(JSON.stringify(queue));
      check(parsed.items.length === 12 && parsed.triageId === "BRA-210-live-2026-11-21", `QUEUE OK: valid queue parses (12 items)`);
      let threw = false;
      try {
        parseQueue("{not json");
      } catch (e) {
        threw = /queue JSON is not valid JSON/.test((e as Error).message);
      }
      check(threw, `QUEUE OK: unparsable queue throws loudly`);
      threw = false;
      try {
        parseQueue(JSON.stringify({ ...queue, items: undefined }));
      } catch (e) {
        threw = /has no items array/.test((e as Error).message);
      }
      check(threw, `QUEUE OK: missing items array throws loudly`);
      threw = false;
      try {
        const bad = JSON.parse(JSON.stringify(queue)) as Record<string, any>;
        (bad.items as any[])[0].bucket = "flying";
        parseQueue(JSON.stringify(bad));
      } catch (e) {
        threw = /unknown bucket/.test((e as Error).message);
      }
      check(threw, `QUEUE OK: unknown bucket throws loudly`);
      threw = false;
      try {
        const bad = JSON.parse(JSON.stringify(queue)) as Record<string, any>;
        delete bad.counts.ready;
        parseQueue(JSON.stringify(bad));
      } catch (e) {
        threw = /counts has no ready number/.test((e as Error).message);
      }
      check(threw, `QUEUE OK: missing counts field throws loudly`);

      // parseGraph: valid + malformed.
      const graph = caseAGraph(queue);
      const gparsed = parseGraph(JSON.stringify(graph));
      check(gparsed.nodes.length === 12 && gparsed.edges.length === 11, `GRAPH OK: valid graph parses (12 nodes, 11 edges)`);
      threw = false;
      try {
        parseGraph("{not json");
      } catch (e) {
        threw = /graph JSON is not valid JSON/.test((e as Error).message);
      }
      check(threw, `GRAPH OK: unparsable graph throws loudly`);
      threw = false;
      try {
        const bad = JSON.parse(JSON.stringify(graph)) as Record<string, any>;
        (bad.edges as any[])[0].kind = "haunts";
        parseGraph(JSON.stringify(bad));
      } catch (e) {
        threw = /unknown kind/.test((e as Error).message);
      }
      check(threw, `GRAPH OK: unknown edge kind throws loudly`);
      threw = false;
      try {
        const bad = JSON.parse(JSON.stringify(graph)) as Record<string, any>;
        delete bad.source.triageId;
        parseGraph(JSON.stringify(bad));
      } catch (e) {
        threw = /source has no triageId string/.test((e as Error).message);
      }
      check(threw, `GRAPH OK: missing source triageId throws loudly`);

      // buildFeed: happy path.
      const goal: GoalOrder = parseGoalOrder(FIXTURE_GOAL);
      const { feed, drift } = buildFeed({ queue, graph, goal, generatedAt: "2026-11-21T14:00:00.000Z" });
      check(
        JSON.stringify(feed.counts) === JSON.stringify({ ready: 8, gatedButSpeculable: 2, blocked: 0, parked: 2, items: 10 }),
        `FEED OK: counts ready 8 / gated 2 / blocked 0 / parked 2 / items 10 (got ${JSON.stringify(feed.counts)})`,
      );
      check(
        JSON.stringify(feed.items.map((i) => i.issueId)) ===
          JSON.stringify(["BRA-212", "BRA-211", "BRA-210", "BRA-216", "BRA-213", "BRA-176", "BRA-178", "BRA-155", "BRA-167", "BRA-160"]),
        `FEED OK: feed order matches queue rank order for ready+gated (got ${JSON.stringify(feed.items.map((i) => i.issueId))})`,
      );
      check(feed.items.every((i) => i.bucket === "ready" || i.bucket === "gated-but-speculable"), `FEED OK: no blocked/parked item is fed`);
      check(!feed.items.some((i) => i.issueId === "BRA-50" || i.issueId === "BRA-124"), `FEED OK: parked BRA-50/BRA-124 excluded, counted in counts.parked`);
      let conflictsOk = true;
      for (const item of feed.items) {
        if (JSON.stringify(item.conflictsWith) !== JSON.stringify(CASE_A_CONFLICTS[item.issueId])) conflictsOk = false;
      }
      check(conflictsOk, `FEED OK: conflictsWith matches the graph's conflict edges (both directions, feed items only, rank order)`);
      check(feed.items[0].rank === 0 && feed.items[9].rank === 9, `FEED OK: rank is the queue index (first 0, last 9)`);
      check(
        feed.source.triageId === "BRA-210-live-2026-11-21" && feed.source.graphGeneratedAt === "2026-11-21T13:30:00.000Z" && feed.source.releasePlan === "GOAL.md r2 order",
        `FEED OK: source carries triageId + graphGeneratedAt + releasePlan (got ${JSON.stringify(feed.source)})`,
      );
      check(drift.length === 4, `FEED OK: drift has 4 entries (got ${drift.length}: ${JSON.stringify(drift.map((d) => d.kind + ":" + d.issueId))})`);
      check(drift.some((d) => d.kind === "unslotted" && d.issueId === "BRA-155"), `FEED OK: drift flags BRA-155 unslotted`);
      check(drift.some((d) => d.kind === "priority-vs-position" && d.issueId === "BRA-211"), `FEED OK: drift flags BRA-211 priority-vs-position`);
      check(drift.some((d) => d.kind === "priority-vs-position" && d.issueId === "BRA-176"), `FEED OK: drift flags BRA-176 priority-vs-position`);
      check(drift.some((d) => d.kind === "priority-vs-position" && d.issueId === "BRA-178"), `FEED OK: drift flags BRA-178 priority-vs-position`);

      // buildFeed: unknown-area items — no conflict edge names them,
      // so conflictsWith is empty; both carry unknown-code-area drift.
      // (The feed applies the graph as given; the unknown-area
      // non-conflict is 251's derivation rule, not a re-derivation
      // here.)
      {
        const uq: RankedQueue = {
          generatedAt: "2026-11-21T14:00:00.000Z",
          source: "test",
          triageId: "T-1",
          counts: { open: 2, ready: 2, gatedButSpeculable: 0, blocked: 0, parked: 0, duplicates: 0, wontFix: 0 },
          items: [
            qi("BRA-900", "unknown one", "Medium", "ready", "unknown"),
            qi("BRA-901", "unknown two", "Medium", "ready", "unknown"),
          ],
        };
        const ug: DependencyGraph = {
          generatedAt: "2026-11-21T14:00:00.000Z",
          source: { triageId: "T-1", queuePath: "/tmp/q.json", queueGeneratedAt: "2026-11-21T14:00:00.000Z" },
          counts: { nodes: 2, edges: 0, ready: 2, gatedButSpeculable: 0, blocked: 0, parked: 0 },
          nodes: uq.items.map((item, i) => ({
            issueId: item.issueId, title: item.title, priority: item.priority, bucket: item.bucket, rank: i,
            codeArea: item.codeArea, decisionGated: false, dependencies: [], blocks: [],
          })),
          edges: [],
        };
        // Both unslotted in the fixture GOAL.md (no position) — the
        // drift check here is only the unknown-code-area kind.
        const { feed: ufeed, drift: udrift } = buildFeed({ queue: uq, graph: ug, goal, generatedAt: "2026-11-21T14:00:00.000Z" });
        check(ufeed.items.every((i) => i.conflictsWith.length === 0), `FEED OK: unknown-area pair with no conflict edge has empty conflictsWith`);
        check(udrift.filter((d) => d.kind === "unknown-code-area").length === 2, `FEED OK: both unknown-area items carry unknown-code-area drift`);
      }

      // buildFeed: a conflict edge between two unknown-area items IS
      // applied as given — the graph is the authority; the feed
      // never re-derives it. (Flagged in the build report.)
      {
        const uq: RankedQueue = {
          generatedAt: "2026-11-21T14:00:00.000Z",
          source: "test",
          triageId: "T-2",
          counts: { open: 2, ready: 2, gatedButSpeculable: 0, blocked: 0, parked: 0, duplicates: 0, wontFix: 0 },
          items: [
            qi("BRA-900", "unknown one", "Medium", "ready", "unknown"),
            qi("BRA-901", "unknown two", "Medium", "ready", "unknown"),
          ],
        };
        const ug: DependencyGraph = {
          generatedAt: "2026-11-21T14:00:00.000Z",
          source: { triageId: "T-2", queuePath: "/tmp/q.json", queueGeneratedAt: "2026-11-21T14:00:00.000Z" },
          counts: { nodes: 2, edges: 1, ready: 2, gatedButSpeculable: 0, blocked: 0, parked: 0 },
          nodes: uq.items.map((item, i) => ({
            issueId: item.issueId, title: item.title, priority: item.priority, bucket: item.bucket, rank: i,
            codeArea: item.codeArea, decisionGated: false, dependencies: [], blocks: [],
          })),
          edges: [{ from: "BRA-900", to: "BRA-901", kind: "conflict" }],
        };
        const { feed: ufeed } = buildFeed({ queue: uq, graph: ug, goal, generatedAt: "2026-11-21T14:00:00.000Z" });
        check(JSON.stringify(ufeed.items[0].conflictsWith) === JSON.stringify(["BRA-901"]), `FEED OK: graph conflict edge between unknown-area items is applied as given`);
      }

      // buildFeed: stale-state — GOAL.md marks the item done but it
      // is still in the queue.
      {
        const sq: RankedQueue = {
          generatedAt: "2026-11-21T14:00:00.000Z",
          source: "test",
          triageId: "T-3",
          counts: { open: 1, ready: 1, gatedButSpeculable: 0, blocked: 0, parked: 0, duplicates: 0, wontFix: 0 },
          items: [qi("BRA-156", "close-out", "High", "ready", "Workflows/library")],
        };
        const sg: DependencyGraph = {
          generatedAt: "2026-11-21T14:00:00.000Z",
          source: { triageId: "T-3", queuePath: "/tmp/q.json", queueGeneratedAt: "2026-11-21T14:00:00.000Z" },
          counts: { nodes: 1, edges: 0, ready: 1, gatedButSpeculable: 0, blocked: 0, parked: 0 },
          nodes: [{ issueId: "BRA-156", title: "close-out", priority: "High", bucket: "ready", rank: 0, codeArea: "Workflows/library", decisionGated: false, dependencies: [], blocks: [] }],
          edges: [],
        };
        const { drift: sdrift } = buildFeed({ queue: sq, graph: sg, goal, generatedAt: "2026-11-21T14:00:00.000Z" });
        check(sdrift.some((d) => d.kind === "stale-state" && d.issueId === "BRA-156"), `FEED OK: drift flags BRA-156 stale-state (GOAL.md done, still queued)`);
      }

      // buildFeed: refusals name the exact error string.
      threw = false;
      try {
        buildFeed({ queue: { ...queue, items: [] }, graph, goal, generatedAt: "2026-11-21T14:00:00.000Z" });
      } catch (e) {
        threw = /queue has zero items/.test((e as Error).message);
      }
      check(threw, `FEED OK: zero-item queue throws loudly`);
      threw = false;
      try {
        buildFeed({ queue, graph: { ...graph, source: { ...graph.source, triageId: "OTHER" } }, goal, generatedAt: "2026-11-21T14:00:00.000Z" });
      } catch (e) {
        threw = /graph triageId "OTHER" does not match queue triageId "BRA-210-live-2026-11-21"/.test((e as Error).message);
      }
      check(threw, `FEED OK: triageId mismatch throws loudly with both ids`);

      // buildFeed: idempotent — same inputs → byte-identical feed.
      const once = buildFeed({ queue, graph, goal, generatedAt: "2026-11-21T14:00:00.000Z" });
      const twice = buildFeed({ queue, graph, goal, generatedAt: "2026-11-21T14:00:00.000Z" });
      check(JSON.stringify(once.feed) === JSON.stringify(twice.feed), `FEED OK: same inputs give byte-identical feed`);

      // parsePublishSummary: valid + malformed.
      const summary = {
        ok: true, feedId: "BRA-252-A", counts: feed.counts, driftCount: drift.length, drift,
        top: feed.items.slice(0, 5).map((i) => i.issueId), sample: feed.items.slice(0, 3),
        feedPath: "/tmp/daily-feed.json", datedFeedPath: "/tmp/daily-feed-2026-11-21.json", bytesWritten: 1234,
      };
      const ps = parsePublishSummary(JSON.stringify(summary));
      check(ps.feedId === "BRA-252-A" && ps.top.length === 5 && ps.sample.length === 3, `SUMMARY OK: valid publish summary parses`);
      threw = false;
      try {
        parsePublishSummary("{not json");
      } catch (e) {
        threw = /publish summary is not valid JSON/.test((e as Error).message);
      }
      check(threw, `SUMMARY OK: unparsable summary throws loudly`);
      threw = false;
      try {
        parsePublishSummary(JSON.stringify({ ...summary, ok: false }));
      } catch (e) {
        threw = /publish summary is not ok/.test((e as Error).message);
      }
      check(threw, `SUMMARY OK: not-ok summary throws loudly`);
      threw = false;
      try {
        parsePublishSummary(JSON.stringify({ ...summary, driftCount: 99 }));
      } catch (e) {
        threw = /driftCount 99 does not match drift length 4/.test((e as Error).message);
      }
      check(threw, `SUMMARY OK: driftCount mismatch throws loudly`);
      threw = false;
      try {
        parsePublishSummary(JSON.stringify({ ...summary, drift: [{ kind: "haunts", issueId: "BRA-1", detail: "x" }] }));
      } catch (e) {
        threw = /drift entry is malformed/.test((e as Error).message);
      }
      check(threw, `SUMMARY OK: malformed drift entry throws loudly`);

      // publishErrorMessage: JSON payload + raw text.
      check(publishErrorMessage(JSON.stringify({ error: "queue-missing", message: "queue file not found: /tmp/q" })) === "queue file not found: /tmp/q", `ERROR OK: JSON error payload unwraps to the message`);
      check(publishErrorMessage("  raw failure text  ") === "raw failure text", `ERROR OK: raw text falls back trimmed`);

      // feedPublishScript: shape only (§D drives it).
      const script = feedPublishScript({
        bunPath: BUN, scriptPath: "/repo/apps/agentts/scripts/daily-feed-publish.ts",
        queuePath: "/tmp/q.json", graphPath: "/tmp/g.json", goalPath: "/tmp/GOAL.md",
        feedPath: "/tmp/daily-feed.json", datedFeedPath: "/tmp/daily-feed-2026-11-21.json",
        feedId: "BRA-252-A", dryRun: false,
      });
      check(script.includes("daily-feed-publish.ts") && script.includes("--queue '/tmp/q.json'") && script.includes("--graph '/tmp/g.json'"), `SCRIPT OK: publish script carries queue + graph paths`);
      check(script.includes("--feed-id 'BRA-252-A'") && !script.includes("--dry-run"), `SCRIPT OK: publish script carries feedId, no dry-run flag when false`);
      const dryScript = feedPublishScript({
        bunPath: BUN, scriptPath: "/repo/apps/agentts/scripts/daily-feed-publish.ts",
        queuePath: "/tmp/q.json", graphPath: "/tmp/g.json", goalPath: "/tmp/GOAL.md",
        feedPath: "/tmp/daily-feed.json", datedFeedPath: "/tmp/daily-feed-2026-11-21.json",
        feedId: "BRA-252-A", dryRun: true,
      });
      check(dryScript.includes("--dry-run"), `SCRIPT OK: dry-run flag present when dryRun true`);

      // buildDailyFeedReport: verdicts + cancelled note.
      const rep = buildDailyFeedReport({
        feedId: "BRA-252-A", verdict: "published", dryRun: false, owner: PM_OWNER, launchedBy: "test-director",
        cancelChecked: true, cancelled: false, counts: feed.counts, feedPath: "/tmp/daily-feed.json",
        datedFeedPath: "/tmp/daily-feed-2026-11-21.json", drift, top: ["BRA-212"], sample: feed.items.slice(0, 1),
      });
      check(rep.verdict === "published" && rep.knownLimit === DAILY_FEED_KNOWN_LIMIT, `REPORT OK: published report carries the known limit verbatim`);
      const crep = buildDailyFeedReport({
        feedId: "BRA-252-A", verdict: "failed", dryRun: false, owner: PM_OWNER, cancelChecked: true, cancelled: true,
        counts: { ready: 0, gatedButSpeculable: 0, blocked: 0, parked: 0, items: 0 },
        feedPath: "/tmp/daily-feed.json", datedFeedPath: "/tmp/daily-feed-2026-11-21.json", drift: [], top: [], sample: [],
      });
      check(crep.notes.some((n) => /run cancelled/.test(n)), `REPORT OK: cancelled report names the cancellation`);

      // Size regression (§C, pure): ~1,200-issue fixture queue +
      // graph, built directly. All items slotted (supporting list),
      // same priority, known areas — zero drift by construction, so
      // the one-line summary the script would print stays small.
      {
        const bigGoalLines = ["# Goal", "", "- **r2 priority order (test):**"];
        const supporting: string[] = [];
        for (let i = 0; i < 1200; i++) supporting.push("BRA-" + (3000 + i));
        bigGoalLines.push("  1. BRA-156 close-out (done Nov 20) → 2. BRA-212 Quality-lead pilot. Supporting fixes (" + supporting.join(", ") + ") fold in. Parallel track: BRA-111 cutover. Out of r2: BRA-50 (r3).");
        bigGoalLines.push("", "## Parallel-work map", "", "- **Workflows/library** — " + supporting.join(", ") + " (`library/x.ts`).", "", "## Other section");
        const bigGoal = parseGoalOrder(bigGoalLines.join("\n"));
        const bigItems: RankedQueueItem[] = [];
        for (let i = 0; i < 1200; i++) {
          bigItems.push(qi("BRA-" + (3000 + i), "bulk item " + i, "Medium", "ready", "Workflows/library"));
        }
        const bigQueue: RankedQueue = {
          generatedAt: "2026-11-21T14:00:00.000Z", source: "test", triageId: "T-BIG",
          counts: { open: 1200, ready: 1200, gatedButSpeculable: 0, blocked: 0, parked: 0, duplicates: 0, wontFix: 0 },
          items: bigItems,
        };
        const bigGraph: DependencyGraph = {
          generatedAt: "2026-11-21T14:00:00.000Z",
          source: { triageId: "T-BIG", queuePath: "/tmp/q.json", queueGeneratedAt: "2026-11-21T14:00:00.000Z" },
          counts: { nodes: 1200, edges: 0, ready: 1200, gatedButSpeculable: 0, blocked: 0, parked: 0 },
          nodes: bigItems.map((item, i) => ({
            issueId: item.issueId, title: item.title, priority: item.priority, bucket: item.bucket, rank: i,
            codeArea: item.codeArea, decisionGated: false, dependencies: [], blocks: [],
          })),
          edges: [],
        };
        const { feed: bigFeed, drift: bigDrift } = buildFeed({ queue: bigQueue, graph: bigGraph, goal: bigGoal, generatedAt: "2026-11-21T14:00:00.000Z" });
        check(bigFeed.counts.items === 1200, `SIZE OK: 1,200-issue queue feeds 1,200 items (got ${bigFeed.counts.items})`);
        check(bigDrift.length === 0, `SIZE OK: bulk fixture has zero drift by construction (got ${bigDrift.length})`);
        const bigSummary = JSON.stringify({
          ok: true, feedId: "T-BIG", counts: bigFeed.counts, driftCount: 0, drift: [],
          top: bigFeed.items.slice(0, 5).map((i) => i.issueId), sample: bigFeed.items.slice(0, 3),
          feedPath: "/tmp/daily-feed.json", datedFeedPath: "/tmp/daily-feed-2026-11-21.json", bytesWritten: 0,
        });
        check(bigSummary.length < 60000, `SIZE OK: 1,200-item summary is ${bigSummary.length} bytes — under the ~60KB trap cap`);
        const bigFeedJson = JSON.stringify(bigFeed);
        check(bigFeedJson.length > 60000, `SIZE OK: the full feed JSON is ${bigFeedJson.length} bytes — over the cap, so it must never cross a trap boundary`);
      }
    }

    // --------------------------------------------- §D live CLI runs
    console.log("\n=== §D live CLI runs on direct ===");
    const queueA = caseAQueue();
    const graphA = caseAGraph(queueA);

    // ---- Case A: happy path.
    {
      const c = buildCase("A-happy", queueA, graphA);
      const out = driveRun("run-bra252-A", c.input);
      if (out) {
        check(out.verdict === "published", `A verdict published (got ${out.verdict}: ${JSON.stringify(out.notes)})`);
        check(out.owner === PM_OWNER, `A owner is the PM lead (got ${out.owner})`);
        check(out.launchedBy === "test-director", `A launchedBy recorded`);
        check(out.cancelChecked === false, `A no cancel check without a runId`);
        check(
          JSON.stringify(out.counts) === JSON.stringify({ ready: 8, gatedButSpeculable: 2, blocked: 0, parked: 2, items: 10 }),
          `A counts match (got ${JSON.stringify(out.counts)})`,
        );
        check(out.drift.length === 4, `A drift has 4 entries (got ${out.drift.length})`);
        check(out.drift.some((d: any) => d.kind === "unslotted" && d.issueId === "BRA-155"), `A drift flags BRA-155 unslotted`);
        check(out.drift.some((d: any) => d.kind === "priority-vs-position" && d.issueId === "BRA-211"), `A drift flags BRA-211 priority-vs-position`);
        check(out.knownLimit === DAILY_FEED_KNOWN_LIMIT, `A report carries the known limit verbatim`);
        check(JSON.stringify(out.top) === JSON.stringify(["BRA-212", "BRA-211", "BRA-210", "BRA-216", "BRA-213"]), `A top is the first 5 feed ids (got ${JSON.stringify(out.top)})`);
        check(out.sample.length === 3 && out.sample[0].issueId === "BRA-212", `A sample is the first 3 feed items`);
        const feed = readJson(c.feedPath);
        check(feed !== null, `A stable feed JSON exists`);
        if (feed) {
          check(feed.feedId === undefined, `A feed JSON carries no run id (it is data, not a report)`);
          check(
            JSON.stringify((feed.items as any[]).map((i: any) => i.issueId)) ===
              JSON.stringify(["BRA-212", "BRA-211", "BRA-210", "BRA-216", "BRA-213", "BRA-176", "BRA-178", "BRA-155", "BRA-167", "BRA-160"]),
            `A feed order matches queue rank order (got ${JSON.stringify((feed.items as any[]).map((i: any) => i.issueId))})`,
          );
          const byId: Record<string, any> = {};
          for (const item of feed.items as any[]) byId[item.issueId] = item;
          let conflictsOk = true;
          for (const id of Object.keys(CASE_A_CONFLICTS)) {
            if (JSON.stringify(byId[id].conflictsWith) !== JSON.stringify(CASE_A_CONFLICTS[id])) conflictsOk = false;
          }
          check(conflictsOk, `A on-disk conflictsWith matches the graph`);
          check(byId["BRA-212"].rank === 0 && byId["BRA-160"].rank === 9, `A on-disk ranks are queue indices`);
          check(feed.source.triageId === "BRA-210-live-2026-11-21" && feed.source.releasePlan === "GOAL.md r2 order", `A on-disk source names the triage run + release plan`);
        }
        const dated = readJson(c.datedFeedPath);
        check(dated !== null && JSON.stringify(dated?.items) === JSON.stringify(feed?.items), `A dated feed JSON matches the stable one`);
      }
    }

    // ---- Case B: dry-run (computes, writes nothing).
    {
      const c = buildCase("B-dryrun", queueA, graphA);
      c.input.run.dryRun = true;
      const out = driveRun("run-bra252-B", c.input);
      if (out) {
        check(out.verdict === "dry-run", `B verdict dry-run (got ${out.verdict}: ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.feedPath) && !fs.existsSync(c.datedFeedPath), `B no outputs written`);
        check(JSON.stringify(out.counts) === JSON.stringify({ ready: 8, gatedButSpeculable: 2, blocked: 0, parked: 2, items: 10 }), `B dry-run still counts 10 items (got ${JSON.stringify(out.counts)})`);
        check(out.drift.length === 4, `B dry-run still computes drift (got ${out.drift.length})`);
      }
    }

    // ---- Case C: missing queue (verdict failed).
    {
      const c = buildCase("C-noqueue", queueA, graphA);
      fs.rmSync(c.queuePath);
      const out = driveRun("run-bra252-C", c.input);
      if (out) {
        check(out.verdict === "failed", `C verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /queue: queue file not found/.test(n)), `C note names the missing queue (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.feedPath) && !fs.existsSync(c.datedFeedPath), `C nothing written`);
      }
    }

    // ---- Case D: unparsable queue (verdict failed).
    {
      const c = buildCase("D-badqueue", queueA, graphA);
      fs.writeFileSync(c.queuePath, "{not json");
      const out = driveRun("run-bra252-D", c.input);
      if (out) {
        check(out.verdict === "failed", `D verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /queue: daily-feed: queue JSON is not valid JSON/.test(n)), `D note names the unparsable queue (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.feedPath) && !fs.existsSync(c.datedFeedPath), `D nothing written`);
      }
    }

    // ---- Case E: zero-item queue (verdict failed).
    {
      const empty: RankedQueue = {
        generatedAt: "2026-11-21T14:00:00.000Z", source: "test", triageId: "BRA-210-live-2026-11-21",
        counts: { open: 0, ready: 0, gatedButSpeculable: 0, blocked: 0, parked: 0, duplicates: 0, wontFix: 0 },
        items: [],
      };
      const c = buildCase("E-emptyqueue", empty, graphA);
      const out = driveRun("run-bra252-E", c.input);
      if (out) {
        check(out.verdict === "failed", `E verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /queue has zero items/.test(n)), `E note names the empty queue (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.feedPath) && !fs.existsSync(c.datedFeedPath), `E nothing written`);
      }
    }

    // ---- Case F: missing graph (verdict failed).
    {
      const c = buildCase("F-nograph", queueA, graphA);
      fs.rmSync(c.graphPath);
      const out = driveRun("run-bra252-F", c.input);
      if (out) {
        check(out.verdict === "failed", `F verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /graph: graph file not found/.test(n)), `F note names the missing graph (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.feedPath) && !fs.existsSync(c.datedFeedPath), `F nothing written`);
      }
    }

    // ---- Case G: unparsable graph (verdict failed).
    {
      const c = buildCase("G-badgraph", queueA, graphA);
      fs.writeFileSync(c.graphPath, "{not json");
      const out = driveRun("run-bra252-G", c.input);
      if (out) {
        check(out.verdict === "failed", `G verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /graph: daily-feed: graph JSON is not valid JSON/.test(n)), `G note names the unparsable graph (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.feedPath) && !fs.existsSync(c.datedFeedPath), `G nothing written`);
      }
    }

    // ---- Case H: triageId mismatch (verdict failed).
    {
      const wrongGraph: DependencyGraph = { ...graphA, source: { ...graphA.source, triageId: "OTHER-RUN" } };
      const c = buildCase("H-mismatch", queueA, wrongGraph);
      const out = driveRun("run-bra252-H", c.input);
      if (out) {
        check(out.verdict === "failed", `H verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /graph triageId "OTHER-RUN" does not match queue triageId "BRA-210-live-2026-11-21"/.test(n)), `H note names the mismatch with both ids (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.feedPath) && !fs.existsSync(c.datedFeedPath), `H nothing written`);
      }
    }

    // ---- Case I: GOAL.md missing (verdict failed).
    {
      const c = buildCase("I-nogoal", queueA, graphA);
      fs.rmSync(path.join(c.goalDir, "GOAL.md"));
      const out = driveRun("run-bra252-I", c.input);
      if (out) {
        check(out.verdict === "failed", `I verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /GOAL\.md: GOAL\.md not found/.test(n)), `I note names the missing GOAL.md (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.feedPath) && !fs.existsSync(c.datedFeedPath), `I nothing written`);
      }
    }

    // ---- Case J: cancelled run (verdict failed, nothing written).
    {
      const c = buildCase("J-cancelled", queueA, graphA);
      const cancelStateDir = path.join(c.dir, "cancel-state");
      fs.mkdirSync(cancelStateDir, { recursive: true });
      fs.writeFileSync(
        path.join(cancelStateDir, "queue.json"),
        JSON.stringify([{ runId: "run-bra252-J", status: "cancelled" }]),
      );
      c.input.project.stateDir = cancelStateDir;
      c.input.run.runId = "run-bra252-J";
      const out = driveRun("run-bra252-J", c.input);
      if (out) {
        check(out.verdict === "failed", `J verdict failed (got ${out.verdict})`);
        check(out.cancelled === true && out.cancelChecked === true, `J report says cancelled + cancelChecked`);
        check(out.notes.some((n: string) => /run cancelled/.test(n)), `J note names the cancellation (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.feedPath) && !fs.existsSync(c.datedFeedPath), `J nothing written`);
      }
    }

    // ---- Case J2: queued (not cancelled) run proceeds, cancelChecked true.
    {
      const c = buildCase("J2-queued", queueA, graphA);
      const cancelStateDir = path.join(c.dir, "cancel-state");
      fs.mkdirSync(cancelStateDir, { recursive: true });
      fs.writeFileSync(
        path.join(cancelStateDir, "queue.json"),
        JSON.stringify([{ runId: "run-bra252-J2", status: "queued" }]),
      );
      c.input.project.stateDir = cancelStateDir;
      c.input.run.runId = "run-bra252-J2";
      const out = driveRun("run-bra252-J2", c.input);
      if (out) {
        check(out.verdict === "published", `J2 verdict published with a queued entry (got ${out.verdict})`);
        check(out.cancelChecked === true && out.cancelled === false, `J2 report says cancelChecked true, not cancelled`);
        check(fs.existsSync(c.feedPath), `J2 feed written`);
      }
    }

    // ---- Case K: no owner.
    // Two halves. Owner ABSENT → the CLI refuses the submit at the
    // input-schema level (owner is required in DailyFeedInput), so no
    // run exists at all. Owner EMPTY → the schema accepts the string
    // and the workflow's own guard refuses with verdict failed.
    {
      const c = buildCase("K-noowner", queueA, graphA);
      const noOwnerInput: Record<string, any> = { ...c.input };
      delete noOwnerInput.owner;
      const absentFile = path.join(WORKDIR, "input-run-bra252-K-absent.json");
      fs.writeFileSync(absentFile, JSON.stringify(noOwnerInput));
      const sub = cli([
        "run", DAILY_FEED,
        "--run-id", "run-bra252-K-absent",
        "--input-file", absentFile,
        "--state-dir", STATE_DIR,
        "--adapter", "direct", "--clock", "real", "--gates", "hold",
      ]);
      check(sub.rc !== 0, `K submit without owner is refused (got rc ${sub.rc})`);
      check(/must have required property 'owner'/.test(sub.out + sub.err), `K refusal names the missing owner (got ${JSON.stringify((sub.out + sub.err).slice(0, 200))})`);
      const out = driveRun("run-bra252-K", { ...c.input, owner: "" });
      if (out) {
        check(out.verdict === "failed", `K verdict failed with empty owner (got ${out.verdict})`);
        check(out.notes.some((n: string) => /no owner string/.test(n)), `K note names the missing owner (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.feedPath) && !fs.existsSync(c.datedFeedPath), `K nothing written`);
      }
    }

    // ---- Case L: idempotent re-run (same input, new runId — the
    // feed content is identical modulo generatedAt).
    {
      const c = buildCase("L-rerun", queueA, graphA);
      const out1 = driveRun("run-bra252-L1", c.input);
      const feed1 = readJson(c.feedPath);
      check(out1 !== null && out1.verdict === "published", `L first run published (got ${out1?.verdict})`);
      const out2 = driveRun("run-bra252-L2", c.input);
      const feed2 = readJson(c.feedPath);
      check(out2 !== null && out2.verdict === "published", `L second run published (got ${out2?.verdict})`);
      if (feed1 && feed2) {
        const norm = (f: Record<string, any>): unknown => ({ ...f, generatedAt: "X" });
        check(JSON.stringify(norm(feed1)) === JSON.stringify(norm(feed2)), `L re-run feed is identical modulo generatedAt`);
      }
    }

    // ---- Case M: sentinel preservation — an unrelated file in the
    // output dir survives, and a stale feed is overwritten.
    {
      const c = buildCase("M-sentinel", queueA, graphA);
      const sentinel = path.join(c.dir, "do-not-touch.txt");
      fs.writeFileSync(sentinel, "sentinel content");
      fs.writeFileSync(c.feedPath, "stale feed content");
      const out = driveRun("run-bra252-M", c.input);
      if (out) {
        check(out.verdict === "published", `M verdict published (got ${out.verdict})`);
        check(read(sentinel) === "sentinel content", `M unrelated file in the output dir survives unchanged`);
        const feed = readJson(c.feedPath);
        check(feed !== null && (feed.items as any[]).length === 10, `M stale feed overwritten with the new feed`);
      }
    }

    // ---- Case N: size regression (~1,200 items through the CLI).
    // The queue + graph files are ~500KB on disk — they never cross
    // a trap boundary. The publish script prints a one-line summary;
    // a summary over the ~60KB cap would crash the host, so a
    // successful drive IS the regression proof.
    {
      const bigGoalLines = ["# Goal", "", "- **r2 priority order (test):**"];
      const supporting: string[] = [];
      for (let i = 0; i < 1200; i++) supporting.push("BRA-" + (3000 + i));
      bigGoalLines.push("  1. BRA-156 close-out (done Nov 20) → 2. BRA-212 Quality-lead pilot. Supporting fixes (" + supporting.join(", ") + ") fold in. Parallel track: BRA-111 cutover. Out of r2: BRA-50 (r3).");
      bigGoalLines.push("", "## Parallel-work map", "", "- **Workflows/library** — " + supporting.join(", ") + " (`library/x.ts`).", "", "## Other section");
      const bigGoalText = bigGoalLines.join("\n");
      const bigItems: RankedQueueItem[] = [];
      for (let i = 0; i < 1200; i++) bigItems.push(qi("BRA-" + (3000 + i), "bulk item " + i, "Medium", "ready", "Workflows/library"));
      const bigQueue: RankedQueue = {
        generatedAt: "2026-11-21T14:00:00.000Z", source: "test", triageId: "T-BIG",
        counts: { open: 1200, ready: 1200, gatedButSpeculable: 0, blocked: 0, parked: 0, duplicates: 0, wontFix: 0 },
        items: bigItems,
      };
      const bigGraph: DependencyGraph = {
        generatedAt: "2026-11-21T14:00:00.000Z",
        source: { triageId: "T-BIG", queuePath: "/tmp/q.json", queueGeneratedAt: "2026-11-21T14:00:00.000Z" },
        counts: { nodes: 1200, edges: 0, ready: 1200, gatedButSpeculable: 0, blocked: 0, parked: 0 },
        nodes: bigItems.map((item, i) => ({
          issueId: item.issueId, title: item.title, priority: item.priority, bucket: item.bucket, rank: i,
          codeArea: item.codeArea, decisionGated: false, dependencies: [], blocks: [],
        })),
        edges: [],
      };
      const dir = path.join(WORKDIR, "cases", "N-size");
      fs.rmSync(dir, { recursive: true, force: true });
      const goalDir = path.join(dir, "goal");
      fs.mkdirSync(goalDir, { recursive: true });
      fs.writeFileSync(path.join(goalDir, "GOAL.md"), bigGoalText);
      const queuePath = path.join(dir, "ranked-queue.json");
      const graphPath = path.join(dir, "dependency-graph.json");
      fs.writeFileSync(queuePath, JSON.stringify(bigQueue));
      fs.writeFileSync(graphPath, JSON.stringify(bigGraph));
      check(fs.statSync(queuePath).size > 60000, `N queue file is over the cap regime (got ${fs.statSync(queuePath).size} bytes)`);
      const input: Record<string, any> = {
        project: { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: STATE_DIR, roster: { pm: PM_OWNER }, thresholds: {} },
        run: {
          feedId: "BRA-252-N-size", queuePath, graphPath, goalPath: path.join(goalDir, "GOAL.md"),
          feedPath: path.join(dir, "daily-feed.json"), datedFeedPath: path.join(dir, "daily-feed-2026-11-21.json"),
          bunPath: BUN,
        },
        launchedBy: "test-director",
        owner: PM_OWNER,
      };
      const out = driveRun("run-bra252-N", input);
      if (out) {
        check(out.verdict === "published", `N verdict published with 1,200 items (got ${out.verdict}: ${JSON.stringify(out.notes)})`);
        check(out.counts.items === 1200, `N counts.items is 1200 (got ${out.counts.items})`);
        check(out.drift.length === 0, `N drift is empty by construction (got ${out.drift.length})`);
        const feed = readJson(path.join(dir, "daily-feed.json"));
        check(feed !== null && (feed.items as any[]).length === 1200, `N feed file has 1,200 items`);
      }
    }

    // ---- Case O: refusal after the cancel check ran reports
    // cancelChecked true (a GOAL.md failure with a runId present —
    // the check ran, it just did not cancel). Guards the report
    // accuracy: the refused() helper reads the live flag.
    {
      const c = buildCase("O-cancelchecked", queueA, graphA);
      const cancelStateDir = path.join(c.dir, "cancel-state");
      fs.mkdirSync(cancelStateDir, { recursive: true });
      fs.writeFileSync(
        path.join(cancelStateDir, "queue.json"),
        JSON.stringify([{ runId: "run-bra252-O", status: "queued" }]),
      );
      c.input.project.stateDir = cancelStateDir;
      c.input.run.runId = "run-bra252-O";
      fs.rmSync(path.join(c.goalDir, "GOAL.md"));
      const out = driveRun("run-bra252-O", c.input);
      if (out) {
        check(out.verdict === "failed", `O verdict failed (got ${out.verdict})`);
        check(out.cancelChecked === true, `O report says cancelChecked true — the check ran before the GOAL.md failure`);
        check(out.cancelled === false, `O report says not cancelled`);
        check(out.notes.some((n: string) => /GOAL\.md: GOAL\.md not found/.test(n)), `O note names the missing GOAL.md (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.feedPath) && !fs.existsSync(c.datedFeedPath), `O nothing written`);
      }
    }
  } finally {
    await stopServer();
  }

  console.log("");
  if (FAILURES.length) {
    console.log(`BRA252 FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS bra252 daily queue feed (inventory check, agentts check, pure unit checks, live scratch-tree runs — all through the CLI on direct)");
  return 0;
}

process.exit(await main());
