#!/usr/bin/env bun
/**
 * Tests for the dependency-mapping workflow (Linear BRA-251).
 *
 * The ranked queue (triage's output) is persisted into the dependency
 * graph the scheduler reads (workflows/library/dependency-mapping.ts):
 * the workflow reads the queue JSON + the GOAL.md release plan from
 * disk in a bun graph script (scripts/dependency-graph.ts), builds
 * the graph with the pure helpers in the workflow file, and writes a
 * dated dependency graph JSON + a stable dependency-graph.json
 * atomically. It never invents a dependency: edges come from the
 * queue's dependencies/blocks or the conflict derivation (same
 * non-unknown codeArea among ready/gated items). It never closes,
 * merges, or decides acceptance.
 *
 *   A. The inventory check passes (suite-inventory.json agrees with
 *      run.sh's section definitions on slug + tier).
 *   B. `agentts check` passes on dependency-mapping.ts (first-run gate).
 *   C. Pure unit checks: shellQuote, parseRankedQueue (valid +
 *      malformed + zero items), parseDependencyGraph (valid +
 *      malformed), buildGraph (dependsOn, blocks, conflict —
 *      including the unknown-area non-conflict and the parked
 *      non-conflict — dropped edges for non-queue targets +
 *      self-dependency, duplicate collapse, deterministic order,
 *      idempotent byte-identical rebuild), compareGraphs (added /
 *      removed + samples), parseGraphSummary (valid + malformed +
 *      counts mismatch), graphErrorMessage, parseRunStatus,
 *      graphScript / cancelCheckScript (shape), buildMappingReport
 *      (mapped / failed / dry-run, every failure named).
 *   D. Live runs through the CLI on direct against scratch trees
 *      (fixture queue JSONs + a fixture GOAL.md in a scratch dir;
 *      outputs to scratch paths, NEVER the real goal hidden files),
 *      asserting verdicts AND on-disk results: A happy path (verdict
 *      mapped, dated + stable graph JSON on disk byte-identical,
 *      counts reconcile, conflict edges match the hand-computed
 *      expectation, edgeChanges empty), B dry-run (verdict dry-run,
 *      output paths absent), C missing queue file (verdict failed),
 *      D unparsable queue (verdict failed), E zero-item queue
 *      (verdict failed), F GOAL.md missing (verdict failed),
 *      G owner missing (verdict failed), H cancelled run (verdict
 *      failed, nothing written), I previous graph (same queue → no
 *      edge changes; changed queue → removed edges named), J size
 *      regression (~1,200-issue fixture queue → verdict mapped,
 *      proving big data never crossed a trap boundary), K refusal
 *      after the cancel check ran reports cancelChecked true. The
 *      full acceptance run (a mapping run on the LIVE queue
 *      producing a graph whose counts reconcile) is a separate
 *      script, not this test.
 *
 * Notes, stated plainly:
 * - A throwaway worker server runs on a random port and
 *   AGENTTS_WORKER_SERVER points at it before any submit: a
 *   Host's notifyEvent posts to the default port 18741 otherwise
 *   — the production server — and test events must never land
 *   there (BRA-133). The state dir is wiped at startup so re-runs
 *   are hermetic (the queue registry keeps run IDs forever).
 * - The live runs' leaf execs inherit this process's env, so
 *   DQUICKTS and TMPDIR must be set (run.sh sets DQUICKTS when
 *   it runs this test; TMPDIR is set here when absent).
 * - Trap-stdout budget: exec-trap stdout caps at ~60KB (Quality probe:
 *   59,561 B passes, 64,111 B crashes). The graph trap therefore
 *   returns only a one-line JSON summary (counts + first-3
 *   samples); the graph file itself never crosses a trap boundary.
 *   Case J keeps its edge count at zero on purpose: 1,190 of its
 *   1,200 queue items are parked with unknown areas, so the graph
 *   is tiny while the queue file itself is ~240KB — the case
 *   proves the big file never crosses a trap boundary, which is
 *   the actual risk.
 * - The §D outputs go to scratch paths, NEVER the real goal hidden
 *   files; the workflow never touches Linear.
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-bra251.ts
 *   (run.sh sets DQUICKTS when it runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import {
  shellQuote,
  parseRankedQueue,
  parseDependencyGraph,
  buildGraph,
  compareGraphs,
  renderGraph,
  parseGraphSummary,
  graphErrorMessage,
  parseRunStatus,
  graphScript,
  cancelCheckScript,
  buildMappingReport,
  MAPPING_KNOWN_LIMIT,
  type RankedQueue,
  type RankedQueueItem,
  type DependencyGraph,
  type GraphEdge,
} from "../workflows/library/dependency-mapping";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const COPY_ROOT = path.resolve(ROOT, "..", "..");
const MAPPING = path.join(ROOT, "workflows", "library", "dependency-mapping.ts");
const WORKDIR = process.env.BRA251_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra251-"));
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
/** The PM lead owns mapping runs (brief: owner is the PM lead). */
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
    if (Date.now() > deadline) throw new Error("bra251 server did not come up within " + deadlineMs + "ms");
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

/** Drive one mapping input through the CLI (submit + queue run +
 * result) and return the parsed result JSON, or null on a CLI failure
 * (the failure is already recorded as a check). */
function driveRun(runId: string, input: unknown): Record<string, any> | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cli([
    "run", MAPPING,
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

/** One fixture queue item. */
function qitem(
  issueId: string,
  title: string,
  priority: string,
  bucket: RankedQueueItem["bucket"],
  dependencies: string[],
  codeArea: string,
  blocks: string[],
  decisionGated = false,
): RankedQueueItem {
  return { issueId, title, priority, bucket, dependencies, codeArea, blocks, decisionGated };
}

/** The fixture queue: 8 items with a hand-computed expected graph.
 * Nodes 8. Edges 5, in build order: (BRA-211→BRA-160, blocks),
 * (BRA-160→BRA-211, dependsOn), (BRA-211→BRA-210, conflict),
 * (BRA-211→BRA-167, conflict), (BRA-210→BRA-167, conflict).
 * Dropped 2 (BRA-999's dependency + block both name BRA-404, which
 * is not in the queue). Counts: ready 4 / gated 2 / blocked 1 /
 * parked 1. BRA-50 is parked in Driver/server — parked never
 * conflicts, even though BRA-213 shares the area. BRA-999 is ready
 * with an unknown area — unknown never conflicts. */
function fixtureQueue(): RankedQueue {
  const items: RankedQueueItem[] = [
    qitem("BRA-211", "attribution", "Urgent", "ready", [], "Workflows/library", ["BRA-160"]),
    qitem("BRA-160", "scheduler", "High", "blocked", ["BRA-211"], "Scheduler", []),
    qitem("BRA-210", "triage workflow", "High", "ready", [], "Workflows/library", []),
    qitem("BRA-213", "long-lived workers", "Medium", "ready", [], "Driver/server", []),
    qitem("BRA-157", "speculative prediction", "Urgent", "gated-but-speculable", [], "Knowledge", [], true),
    qitem("BRA-167", "doc workflow", "Medium", "gated-but-speculable", [], "Workflows/library", [], true),
    qitem("BRA-50", "named routing", "Medium", "parked", [], "Driver/server", []),
    qitem("BRA-999", "unmapped item", "Low", "ready", ["BRA-404"], "unknown", ["BRA-404"]),
  ];
  return {
    generatedAt: "2026-11-21T13:25:29.259Z",
    source: "linear:P-BRA-2 + /goal/GOAL.md",
    triageId: "BRA-210-live-2026-11-21",
    counts: { open: 8, ready: 4, gatedButSpeculable: 2, blocked: 1, parked: 1, duplicates: 0, wontFix: 0 },
    items,
  };
}

const EXPECTED_EDGES: GraphEdge[] = [
  { from: "BRA-211", to: "BRA-160", kind: "blocks" },
  { from: "BRA-160", to: "BRA-211", kind: "dependsOn" },
  { from: "BRA-211", to: "BRA-210", kind: "conflict" },
  { from: "BRA-211", to: "BRA-167", kind: "conflict" },
  { from: "BRA-210", to: "BRA-167", kind: "conflict" },
];

/** Build a §D case dir: fixture GOAL.md + fixture queue JSON +
 * output paths + a mapping run input. */
function buildCase(name: string, queue: RankedQueue = fixtureQueue()): {
  dir: string;
  goalPath: string;
  queuePath: string;
  graphPath: string;
  datedGraphPath: string;
  workDir: string;
  resumeDir: string;
  input: Record<string, any>;
} {
  const dir = path.join(WORKDIR, "cases", name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const goalPath = path.join(dir, "GOAL.md");
  fs.writeFileSync(goalPath, "# Goal\n\n- **r2 priority order:** 1. BRA-211 → 2. BRA-210.\n");
  const queuePath = path.join(dir, "ranked-queue.json");
  fs.writeFileSync(queuePath, JSON.stringify(queue, null, 2) + "\n");
  const graphPath = path.join(dir, "dependency-graph.json");
  const datedGraphPath = path.join(dir, "dependency-graph-2026-11-21.json");
  const workDir = path.join(dir, "work");
  const resumeDir = path.join(dir, "resume");
  const input: Record<string, any> = {
    project: { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: STATE_DIR, roster: { pm: PM_OWNER, implementation: "3e85493f-f748-4bcd-bec6-94be9c25b282" }, thresholds: {}, workDir, resumeDir },
    run: {
      mappingId: "BRA-251-" + name,
      queuePath,
      goalPath,
      graphPath,
      datedGraphPath,
      bunPath: BUN,
    },
    launchedBy: "test-director",
    owner: PM_OWNER,
  };
  return { dir, goalPath, queuePath, graphPath, datedGraphPath, workDir, resumeDir, input };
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
      const r = cli(["check", MAPPING, "--state-dir", STATE_DIR]);
      check(r.rc === 0, `CHECK OK: agentts check exits 0 on dependency-mapping.ts (got ${r.rc}: ${(r.out + r.err).slice(0, 200)})`);
      check(r.out.includes("CHECK OK"), `CHECK OK: check prints CHECK OK (got ${JSON.stringify(r.out.slice(0, 160))})`);
      check(r.out.includes("mapDependencies(DependencyMappingInput)"), `CHECK OK: entry is mapDependencies(DependencyMappingInput) (got ${JSON.stringify(r.out.slice(0, 160))})`);
    }

    // --------------------------------------------- §C pure unit checks
    console.log("\n=== §C pure unit checks ===");
    {
      // shellQuote: plain, and a single quote closes + reopens.
      check(shellQuote("abc") === "'abc'", `QUOTE OK: plain string quoted (got ${shellQuote("abc")})`);
      check(shellQuote("a'b") === "'a'\\''b'", `QUOTE OK: single quote escaped (got ${shellQuote("a'b")})`);
      check(shellQuote("") === "''", `QUOTE OK: empty string quoted`);

      // parseRankedQueue: valid, then every malformation throws loudly.
      const q = fixtureQueue();
      const parsed = parseRankedQueue(JSON.stringify(q));
      check(parsed.items.length === 8 && parsed.triageId === "BRA-210-live-2026-11-21", `PARSE OK: fixture queue parses (got ${parsed.items.length} items)`);
      check(parsed.items[0].issueId === "BRA-211" && parsed.items[0].bucket === "ready", `PARSE OK: first item parses`);
      check(parsed.counts.ready === 4 && parsed.counts.parked === 1, `PARSE OK: counts parse`);
      let threw = false;
      try {
        parseRankedQueue("{not json");
      } catch (e) {
        threw = /not valid JSON/.test((e as Error).message);
      }
      check(threw, `PARSE OK: non-JSON queue throws loudly`);
      threw = false;
      try {
        parseRankedQueue(JSON.stringify(["an", "array"]));
      } catch (e) {
        threw = /not a JSON object/.test((e as Error).message);
      }
      check(threw, `PARSE OK: array queue throws loudly`);
      threw = false;
      try {
        parseRankedQueue(JSON.stringify({ triageId: "T", source: "s", counts: q.counts, items: q.items }));
      } catch (e) {
        threw = /no generatedAt string/.test((e as Error).message);
      }
      check(threw, `PARSE OK: queue without generatedAt throws loudly`);
      threw = false;
      try {
        parseRankedQueue(JSON.stringify({ generatedAt: q.generatedAt, triageId: "T", source: "s", items: q.items }));
      } catch (e) {
        threw = /no counts object/.test((e as Error).message);
      }
      check(threw, `PARSE OK: queue without counts throws loudly`);
      threw = false;
      try {
        parseRankedQueue(JSON.stringify({ generatedAt: q.generatedAt, triageId: "T", source: "s", counts: q.counts }));
      } catch (e) {
        threw = /no items array/.test((e as Error).message);
      }
      check(threw, `PARSE OK: queue without items throws loudly`);
      threw = false;
      try {
        parseRankedQueue(JSON.stringify({ generatedAt: q.generatedAt, triageId: "T", source: "s", counts: q.counts, items: [] }));
      } catch (e) {
        threw = /zero items/.test((e as Error).message);
      }
      check(threw, `PARSE OK: zero-item queue throws loudly with its own message`);
      threw = false;
      try {
        parseRankedQueue(JSON.stringify({ ...q, items: [{ title: "t", priority: "High", bucket: "ready", dependencies: [], codeArea: "X", blocks: [], decisionGated: false }] }));
      } catch (e) {
        threw = /no issueId string/.test((e as Error).message);
      }
      check(threw, `PARSE OK: item without issueId throws loudly`);
      threw = false;
      try {
        parseRankedQueue(JSON.stringify({ ...q, items: [qitem("BRA-1", "t", "High", "bogus" as RankedQueueItem["bucket"], [], "X", [])] }));
      } catch (e) {
        threw = /no valid bucket string/.test((e as Error).message);
      }
      check(threw, `PARSE OK: item with a bogus bucket throws loudly`);
      threw = false;
      try {
        parseRankedQueue(JSON.stringify({ ...q, items: [qitem("BRA-1", "t", "High", "ready", [123 as unknown as string], "X", [])] }));
      } catch (e) {
        threw = /no dependencies string array/.test((e as Error).message);
      }
      check(threw, `PARSE OK: item with a non-string dependency throws loudly`);

      // parseDependencyGraph: round-trip through buildGraph +
      // renderGraph, then malformations throw loudly.
      const built = buildGraph({ queue: q, queuePath: "/q/ranked-queue.json" });
      const rendered = renderGraph(built.graph);
      const back = parseDependencyGraph(rendered);
      check(back.nodes.length === 8 && back.edges.length === 5, `GRAPH-PARSE OK: round-trip parses (got ${back.nodes.length} nodes / ${back.edges.length} edges)`);
      check(back.source.queuePath === "/q/ranked-queue.json" && back.generatedAt === q.generatedAt, `GRAPH-PARSE OK: source + generatedAt round-trip`);
      threw = false;
      try {
        parseDependencyGraph("{not json");
      } catch (e) {
        threw = /not valid JSON/.test((e as Error).message);
      }
      check(threw, `GRAPH-PARSE OK: non-JSON graph throws loudly`);
      threw = false;
      try {
        parseDependencyGraph(JSON.stringify({ generatedAt: "t", source: built.graph.source, counts: built.graph.counts, nodes: built.graph.nodes }));
      } catch (e) {
        threw = /no nodes\/edges arrays/.test((e as Error).message);
      }
      check(threw, `GRAPH-PARSE OK: graph without edges throws loudly`);
      threw = false;
      try {
        parseDependencyGraph(JSON.stringify({ ...built.graph, edges: [{ from: "A", to: "B", kind: "bogus" }] }));
      } catch (e) {
        threw = /edge is malformed/.test((e as Error).message);
      }
      check(threw, `GRAPH-PARSE OK: edge with a bogus kind throws loudly`);

      // buildGraph: the fixture's hand-computed expectation.
      check(
        JSON.stringify(built.graph.counts) === JSON.stringify({ nodes: 8, edges: 5, ready: 4, gatedButSpeculable: 2, blocked: 1, parked: 1 }),
        `BUILD OK: counts match (got ${JSON.stringify(built.graph.counts)})`,
      );
      check(JSON.stringify(built.graph.edges) === JSON.stringify(EXPECTED_EDGES), `BUILD OK: edges match in build order (got ${JSON.stringify(built.graph.edges)})`);
      check(built.droppedEdges === 2, `BUILD OK: droppedEdges is 2 — BRA-999's dep + block both name BRA-404, outside the queue (got ${built.droppedEdges})`);
      check(built.graph.nodes[0].rank === 0 && built.graph.nodes[7].rank === 7, `BUILD OK: rank is the queue index`);
      check(built.graph.nodes[0].issueId === "BRA-211" && built.graph.nodes[7].issueId === "BRA-999", `BUILD OK: node order is queue order`);
      check(built.graph.nodes[7].dependencies.includes("BRA-404") && built.graph.nodes[7].blocks.includes("BRA-404"), `BUILD OK: the node record keeps the dropped dep/block — only the edge is dropped`);
      check(!built.graph.edges.some((e) => e.kind === "conflict" && (e.from === "BRA-50" || e.to === "BRA-50")), `BUILD OK: parked BRA-50 never conflicts, even though BRA-213 shares Driver/server`);
      check(!built.graph.edges.some((e) => e.kind === "conflict" && (e.from === "BRA-999" || e.to === "BRA-999")), `BUILD OK: unknown-area BRA-999 never conflicts`);
      check(built.graph.generatedAt === q.generatedAt, `BUILD OK: generatedAt is the queue's generatedAt (deterministic rebuild)`);
      // Self-dependency + duplicate collapse.
      const selfQ: RankedQueue = {
        ...q,
        items: [
          qitem("BRA-1", "self", "High", "ready", ["BRA-1", "BRA-2", "BRA-2"], "Area", ["BRA-1"]),
          qitem("BRA-2", "other", "High", "ready", [], "Other", []),
        ],
        counts: { open: 2, ready: 2, gatedButSpeculable: 0, blocked: 0, parked: 0, duplicates: 0, wontFix: 0 },
      };
      const selfBuilt = buildGraph({ queue: selfQ, queuePath: "/q" });
      check(
        JSON.stringify(selfBuilt.graph.edges) === JSON.stringify([{ from: "BRA-1", to: "BRA-2", kind: "dependsOn" }]),
        `BUILD OK: self-dependency dropped, duplicate dependency collapsed (got ${JSON.stringify(selfBuilt.graph.edges)})`,
      );
      check(selfBuilt.droppedEdges === 2, `BUILD OK: self-dep counts twice dropped — once as dep, once as block (got ${selfBuilt.droppedEdges})`);
      // Idempotent rebuild: same queue renders byte-identically.
      const again = buildGraph({ queue: q, queuePath: "/q/ranked-queue.json" });
      check(renderGraph(again.graph) === rendered, `BUILD OK: same queue renders byte-identically`);
      // Empty-dependency queue: nodes, no edges.
      const emptyDeps: RankedQueue = {
        ...q,
        items: [qitem("BRA-1", "solo", "High", "ready", [], "Solo", [])],
        counts: { open: 1, ready: 1, gatedButSpeculable: 0, blocked: 0, parked: 0, duplicates: 0, wontFix: 0 },
      };
      const solo = buildGraph({ queue: emptyDeps, queuePath: "/q" });
      check(solo.graph.edges.length === 0 && solo.droppedEdges === 0, `BUILD OK: a queue with no relations yields no edges`);

      // compareGraphs: added / removed + first-3 samples.
      const changed: RankedQueue = {
        ...q,
        items: q.items.filter((i) => i.issueId !== "BRA-167"),
        counts: { open: 7, ready: 4, gatedButSpeculable: 1, blocked: 1, parked: 1, duplicates: 0, wontFix: 0 },
      };
      const changedBuilt = buildGraph({ queue: changed, queuePath: "/q/ranked-queue.json" });
      const diff = compareGraphs(built.graph, changedBuilt.graph);
      check(diff.added === 0 && diff.removed === 2, `DIFF OK: dropping BRA-167 removes 2 edges (got added ${diff.added} / removed ${diff.removed})`);
      check(
        JSON.stringify(diff.removedSample) ===
          JSON.stringify([
            { from: "BRA-211", to: "BRA-167", kind: "conflict" },
            { from: "BRA-210", to: "BRA-167", kind: "conflict" },
          ]),
        `DIFF OK: removed sample names the two conflict edges (got ${JSON.stringify(diff.removedSample)})`,
      );
      const sameDiff = compareGraphs(built.graph, built.graph);
      check(sameDiff.added === 0 && sameDiff.removed === 0 && sameDiff.addedSample.length === 0, `DIFF OK: identical graphs diff empty`);
      const addedDiff = compareGraphs(changedBuilt.graph, built.graph);
      check(addedDiff.added === 2 && addedDiff.removed === 0, `DIFF OK: the reverse direction reports 2 added`);

      // parseGraphSummary: valid + malformed + counts mismatch.
      const goodSummary = JSON.stringify({
        ok: true,
        mappingId: "M-1",
        counts: { nodes: 8, edges: 5, ready: 4, gatedButSpeculable: 2, blocked: 1, parked: 1 },
        edgesByKind: { dependsOn: 1, blocks: 1, conflict: 3 },
        droppedEdges: 2,
        edgeChanges: { added: 0, removed: 0, addedSample: [], removedSample: [] },
        graphPath: "/g.json",
        datedGraphPath: "/d.json",
        stableGraphPath: "/g.json",
        bytesWritten: 1234,
        top: ["BRA-211", "BRA-160", "BRA-210"],
        sampleNodes: built.graph.nodes.slice(0, 3),
        sampleEdges: EXPECTED_EDGES.slice(0, 3),
      });
      const gs = parseGraphSummary(goodSummary + "\n");
      check(gs.counts.edges === 5 && gs.edgesByKind.conflict === 3 && gs.droppedEdges === 2, `SUMMARY OK: valid summary parses`);
      check(gs.top[0] === "BRA-211" && gs.sampleEdges[0].kind === "blocks", `SUMMARY OK: top + sample edges parse`);
      threw = false;
      try {
        parseGraphSummary("{not json");
      } catch (e) {
        threw = /not valid JSON/.test((e as Error).message);
      }
      check(threw, `SUMMARY OK: non-JSON summary throws loudly`);
      threw = false;
      try {
        parseGraphSummary(JSON.stringify({ ok: false }));
      } catch (e) {
        threw = /not ok/.test((e as Error).message);
      }
      check(threw, `SUMMARY OK: not-ok summary throws loudly`);
      threw = false;
      try {
        parseGraphSummary(JSON.stringify({ ...JSON.parse(goodSummary), edgesByKind: { dependsOn: 1, blocks: 1, conflict: 4 } }));
      } catch (e) {
        threw = /does not match the kind counts' sum/.test((e as Error).message);
      }
      check(threw, `SUMMARY OK: edges/kind-count mismatch throws loudly`);
      threw = false;
      try {
        parseGraphSummary(JSON.stringify({ ...JSON.parse(goodSummary), counts: { nodes: 9, edges: 5, ready: 4, gatedButSpeculable: 2, blocked: 1, parked: 1 } }));
      } catch (e) {
        threw = /does not match the bucket counts' sum/.test((e as Error).message);
      }
      check(threw, `SUMMARY OK: nodes/bucket-count mismatch throws loudly`);

      // graphErrorMessage: error JSON yields its message, else raw text.
      check(graphErrorMessage(JSON.stringify({ error: "queue-missing", message: "queue file not found: /x" })) === "queue file not found: /x", `GRAPH-ERR OK: error JSON yields its message`);
      check(graphErrorMessage("  raw text  \n") === "raw text", `GRAPH-ERR OK: non-JSON falls back to raw text`);

      // parseRunStatus: valid + malformed.
      check(parseRunStatus("STATUS cancelled\n") === "cancelled", `STATUS OK: STATUS line parses`);
      threw = false;
      try {
        parseRunStatus("garbage\n");
      } catch (e) {
        threw = /not a STATUS line/.test((e as Error).message);
      }
      check(threw, `STATUS OK: non-STATUS line throws loudly`);

      // Script builders: shape only (the §D cases drive them).
      const gScript = graphScript({
        bunPath: BUN, scriptPath: "/r/scripts/dependency-graph.ts", queuePath: "/q/q.json", goalPath: "/g/GOAL.md",
        graphPath: "/o/g.json", datedGraphPath: "/o/d.json", mappingId: "M-1", dryRun: false,
      });
      check(gScript.includes("scripts/dependency-graph.ts") && gScript.includes("--queue") && gScript.includes("--goal") && gScript.includes("--mapping-id"), `SCRIPT OK: graph script invokes dependency-graph.ts with its flags`);
      check(!gScript.includes("--dry-run") && !gScript.includes("--previous"), `SCRIPT OK: graph script omits --dry-run + --previous when absent`);
      check(
        graphScript({ bunPath: BUN, scriptPath: "/r/scripts/dependency-graph.ts", queuePath: "/q", goalPath: "/g", graphPath: "/o/g", datedGraphPath: "/o/d", previousGraphPath: "/o/p.json", mappingId: "M", dryRun: true }).includes("--previous") &&
          graphScript({ bunPath: BUN, scriptPath: "/r/scripts/dependency-graph.ts", queuePath: "/q", goalPath: "/g", graphPath: "/o/g", datedGraphPath: "/o/d", mappingId: "M", dryRun: true }).includes("--dry-run"),
        `SCRIPT OK: graph script adds --previous + --dry-run when present`,
      );
      const cancelScript = cancelCheckScript("/state", "run-1");
      check(cancelScript.includes("queue.json") && cancelScript.includes("STATUS ") && cancelScript.includes("run-1"), `SCRIPT OK: cancel script reads queue.json and prints STATUS`);
      check(cancelScript.includes("SystemExit(2)") && cancelScript.includes("SystemExit(3)"), `SCRIPT OK: cancel script has the no-entry (2) + missing-file (3) exits`);

      // buildMappingReport: verdicts + known limit + failures named.
      const baseReport = {
        mappingId: "M-1", owner: PM_OWNER, launchedBy: "d", cancelChecked: true, cancelled: false,
        graphPath: "/g", datedGraphPath: "/d", goalPath: "/goal",
        counts: { nodes: 8, edges: 5, ready: 4, gatedButSpeculable: 2, blocked: 1, parked: 1 },
        edgesByKind: { dependsOn: 1, blocks: 1, conflict: 3 },
        droppedEdges: 2,
        edgeChanges: { added: 0, removed: 0, addedSample: [], removedSample: [] },
        sampleNodes: built.graph.nodes.slice(0, 3),
        sampleEdges: EXPECTED_EDGES.slice(0, 3),
      };
      const rMapped = buildMappingReport({ ...baseReport, verdict: "mapped", dryRun: false });
      check(rMapped.verdict === "mapped" && rMapped.knownLimit === MAPPING_KNOWN_LIMIT, `REPORT OK: mapped report carries the known limit verbatim`);
      check(rMapped.notes.some((n) => /2 dependencies\/blocks named issues outside the queue/.test(n)), `REPORT OK: mapped report names the dropped edges (got ${JSON.stringify(rMapped.notes)})`);
      const rDry = buildMappingReport({ ...baseReport, verdict: "dry-run", dryRun: true });
      check(rDry.verdict === "dry-run" && rDry.dryRun === true, `REPORT OK: dry-run report`);
      const rFailed = buildMappingReport({ ...baseReport, verdict: "failed", dryRun: false, extraNotes: ["graph: queue problem: queue file not found: /x"] });
      check(rFailed.verdict === "failed" && rFailed.notes[0] === "graph: queue problem: queue file not found: /x", `REPORT OK: failed report names the failure first`);
      const rCancelled = buildMappingReport({ ...baseReport, verdict: "failed", dryRun: false, cancelled: true });
      check(rCancelled.cancelled === true && rCancelled.notes.some((n) => /run cancelled/.test(n)), `REPORT OK: cancelled report says the run was cancelled`);
    }

    // --------------------------------------------- §D live CLI runs
    console.log("\n=== §D live CLI runs on direct (fixture queues) ===");

    // ---- Case A: happy path.
    {
      const c = buildCase("A-happy");
      const out = driveRun("run-bra251-A", c.input);
      if (out) {
        check(out.verdict === "mapped", `A verdict mapped (got ${out.verdict}: ${JSON.stringify(out.notes)})`);
        check(out.owner === PM_OWNER, `A owner is the PM lead (got ${out.owner})`);
        check(out.launchedBy === "test-director", `A launchedBy recorded`);
        check(out.cancelChecked === false, `A no cancel check without a runId`);
        check(
          JSON.stringify(out.counts) === JSON.stringify({ nodes: 8, edges: 5, ready: 4, gatedButSpeculable: 2, blocked: 1, parked: 1 }),
          `A counts match (got ${JSON.stringify(out.counts)})`,
        );
        check(
          JSON.stringify(out.edgesByKind) === JSON.stringify({ dependsOn: 1, blocks: 1, conflict: 3 }),
          `A edges by kind match (got ${JSON.stringify(out.edgesByKind)})`,
        );
        check(out.droppedEdges === 2, `A droppedEdges is 2 (got ${out.droppedEdges})`);
        check(
          JSON.stringify(out.edgeChanges) === JSON.stringify({ added: 0, removed: 0, addedSample: [], removedSample: [] }),
          `A edgeChanges empty without a previous graph (got ${JSON.stringify(out.edgeChanges)})`,
        );
        check(JSON.stringify(out.sampleEdges) === JSON.stringify(EXPECTED_EDGES.slice(0, 3)), `A sample edges are the first 3 (got ${JSON.stringify(out.sampleEdges)})`);
        check(out.sampleNodes.map((n: any) => n.issueId).join(",") === "BRA-211,BRA-160,BRA-210", `A sample nodes are the first 3 (got ${JSON.stringify(out.sampleNodes.map((n: any) => n.issueId))})`);
        check(out.notes.some((n: string) => /2 dependencies\/blocks named issues outside the queue/.test(n)), `A report names the dropped edges (got ${JSON.stringify(out.notes)})`);
        check(out.knownLimit === MAPPING_KNOWN_LIMIT, `A report carries the known limit verbatim`);
        const graph = readJson(c.graphPath);
        check(graph !== null, `A dated graph JSON exists`);
        if (graph) {
          check(graph.nodes.length === 8 && graph.edges.length === 5, `A graph has 8 nodes / 5 edges`);
          check(JSON.stringify(graph.edges) === JSON.stringify(EXPECTED_EDGES), `A graph edges match the hand-computed expectation`);
          check(graph.generatedAt === "2026-11-21T13:25:29.259Z", `A graph generatedAt is the queue's generatedAt`);
          check(graph.source.triageId === "BRA-210-live-2026-11-21" && graph.source.queuePath === c.queuePath, `A graph source names the triage id + queue path`);
          check((graph.nodes as any[])[0].rank === 0 && (graph.nodes as any[])[7].rank === 7, `A graph ranks are queue indices`);
        }
        const stable = readJson(c.datedGraphPath);
        check(stable !== null && read(c.graphPath) === read(c.datedGraphPath), `A stable graph JSON is byte-identical to the dated one`);
        const reparsed = graph !== null ? parseDependencyGraph(read(c.graphPath) as string) : null;
        check(reparsed !== null && reparsed.edges.length === 5, `A written graph parses back with the workflow's own parser`);
      }
    }

    // ---- Case B: dry-run (computes, writes nothing).
    {
      const c = buildCase("B-dryrun");
      c.input.run.dryRun = true;
      const out = driveRun("run-bra251-B", c.input);
      if (out) {
        check(out.verdict === "dry-run", `B verdict dry-run (got ${out.verdict}: ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.graphPath) && !fs.existsSync(c.datedGraphPath), `B no outputs written`);
        check(JSON.stringify(out.counts) === JSON.stringify({ nodes: 8, edges: 5, ready: 4, gatedButSpeculable: 2, blocked: 1, parked: 1 }), `B dry-run still counts 8 nodes / 5 edges (got ${JSON.stringify(out.counts)})`);
      }
    }

    // ---- Case C: missing queue file (verdict failed).
    {
      const c = buildCase("C-noqueue");
      fs.rmSync(c.queuePath);
      const out = driveRun("run-bra251-C", c.input);
      if (out) {
        check(out.verdict === "failed", `C verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /graph: queue problem: queue file not found/.test(n)), `C note names the missing queue (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.graphPath) && !fs.existsSync(c.datedGraphPath), `C nothing written`);
      }
    }

    // ---- Case D: unparsable queue (verdict failed).
    {
      const c = buildCase("D-unparsable");
      fs.writeFileSync(c.queuePath, "{not json");
      const out = driveRun("run-bra251-D", c.input);
      if (out) {
        check(out.verdict === "failed", `D verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /graph: queue problem: .*not valid JSON/.test(n)), `D note names the unparsable queue (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.graphPath) && !fs.existsSync(c.datedGraphPath), `D nothing written`);
      }
    }

    // ---- Case E: zero-item queue (verdict failed).
    {
      const emptyQ: RankedQueue = {
        generatedAt: "2026-11-21T00:00:00.000Z",
        source: "test",
        triageId: "T-empty",
        counts: { open: 0, ready: 0, gatedButSpeculable: 0, blocked: 0, parked: 0, duplicates: 0, wontFix: 0 },
        items: [],
      };
      const c = buildCase("E-zero", emptyQ);
      const out = driveRun("run-bra251-E", c.input);
      if (out) {
        check(out.verdict === "failed", `E verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /graph: queue problem: .*zero items/.test(n)), `E note names the zero-item queue (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.graphPath) && !fs.existsSync(c.datedGraphPath), `E nothing written`);
      }
    }

    // ---- Case F: GOAL.md missing (verdict failed).
    {
      const c = buildCase("F-nogoal");
      fs.rmSync(c.goalPath);
      const out = driveRun("run-bra251-F", c.input);
      if (out) {
        check(out.verdict === "failed", `F verdict failed (got ${out.verdict})`);
        check(out.notes.some((n: string) => /graph: GOAL\.md problem: GOAL\.md not found/.test(n)), `F note names the missing GOAL.md (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.graphPath) && !fs.existsSync(c.datedGraphPath), `F nothing written`);
      }
    }

    // ---- Case G: owner missing.
    // Two halves. Owner ABSENT → the CLI refuses the submit at the
    // input-schema level (owner is required in DependencyMappingInput),
    // so no run exists at all. Owner EMPTY → the schema accepts the
    // string and the workflow's own guard refuses with verdict
    // failed. Either way a run without an owner never proceeds.
    {
      const c = buildCase("G-noowner");
      const noOwnerInput: Record<string, any> = { ...c.input };
      delete noOwnerInput.owner;
      const absentFile = path.join(WORKDIR, "input-run-bra251-G-absent.json");
      fs.writeFileSync(absentFile, JSON.stringify(noOwnerInput));
      const sub = cli([
        "run", MAPPING,
        "--run-id", "run-bra251-G-absent",
        "--input-file", absentFile,
        "--state-dir", STATE_DIR,
        "--adapter", "direct", "--clock", "real", "--gates", "hold",
      ]);
      check(sub.rc !== 0, `G submit without owner is refused (got rc ${sub.rc})`);
      check(/must have required property 'owner'/.test(sub.out + sub.err), `G refusal names the missing owner (got ${JSON.stringify((sub.out + sub.err).slice(0, 200))})`);
      const out = driveRun("run-bra251-G", { ...c.input, owner: "" });
      if (out) {
        check(out.verdict === "failed", `G verdict failed with empty owner (got ${out.verdict})`);
        check(out.notes.some((n: string) => /no owner string/.test(n)), `G note names the missing owner (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.graphPath) && !fs.existsSync(c.datedGraphPath), `G nothing written`);
      }
    }

    // ---- Case H: cancelled run (verdict failed, nothing written).
    // The cancel check reads project.stateDir/queue.json — a scratch
    // dir with a hand-crafted entry marking this run cancelled,
    // while the real run lives in the test's state dir. Deterministic:
    // no timing race, no live cancel needed.
    {
      const c = buildCase("H-cancelled");
      const cancelStateDir = path.join(c.dir, "cancel-state");
      fs.mkdirSync(cancelStateDir, { recursive: true });
      fs.writeFileSync(
        path.join(cancelStateDir, "queue.json"),
        JSON.stringify([{ runId: "run-bra251-H", status: "cancelled" }]),
      );
      c.input.project.stateDir = cancelStateDir;
      c.input.run.runId = "run-bra251-H";
      const out = driveRun("run-bra251-H", c.input);
      if (out) {
        check(out.verdict === "failed", `H verdict failed (got ${out.verdict})`);
        check(out.cancelled === true && out.cancelChecked === true, `H report says cancelled + cancelChecked`);
        check(out.notes.some((n: string) => /run cancelled/.test(n)), `H note names the cancellation (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.graphPath) && !fs.existsSync(c.datedGraphPath), `H nothing written`);
      }
    }

    // ---- Case I: previous graph (same queue → no changes; changed
    // queue → removed edges named). The first run writes the graph;
    // the second run diffs against it with the same queue; the third
    // run diffs against it with BRA-167 removed.
    {
      const c = buildCase("I-previous");
      const outA = driveRun("run-bra251-Ia", c.input);
      if (outA) {
        check(outA.verdict === "mapped", `I first run verdict mapped (got ${outA.verdict})`);
        check(outA.edgeChanges.added === 0 && outA.edgeChanges.removed === 0, `I first run has no previous graph, so no edge changes`);
        const prevPath = path.join(c.dir, "previous-graph.json");
        fs.copyFileSync(c.graphPath, prevPath);
        const inputB = JSON.parse(JSON.stringify(c.input)) as Record<string, any>;
        inputB.run.previousGraphPath = prevPath;
        inputB.run.mappingId = "BRA-251-I-previous-same";
        const outB = driveRun("run-bra251-Ib", inputB);
        if (outB) {
          check(outB.verdict === "mapped", `I same-queue rerun verdict mapped (got ${outB.verdict})`);
          check(outB.edgeChanges.added === 0 && outB.edgeChanges.removed === 0, `I same queue → no edge changes (got ${JSON.stringify(outB.edgeChanges)})`);
        }
        const changedQ = fixtureQueue();
        changedQ.items = changedQ.items.filter((i) => i.issueId !== "BRA-167");
        changedQ.counts = { open: 7, ready: 4, gatedButSpeculable: 1, blocked: 1, parked: 1, duplicates: 0, wontFix: 0 };
        const changedQueuePath = path.join(c.dir, "ranked-queue-changed.json");
        fs.writeFileSync(changedQueuePath, JSON.stringify(changedQ, null, 2) + "\n");
        const inputC = JSON.parse(JSON.stringify(c.input)) as Record<string, any>;
        inputC.run.queuePath = changedQueuePath;
        inputC.run.previousGraphPath = prevPath;
        inputC.run.mappingId = "BRA-251-I-previous-changed";
        const outC = driveRun("run-bra251-Ic", inputC);
        if (outC) {
          check(outC.verdict === "mapped", `I changed-queue rerun verdict mapped (got ${outC.verdict})`);
          check(outC.edgeChanges.added === 0 && outC.edgeChanges.removed === 2, `I dropping BRA-167 removes 2 edges (got ${JSON.stringify(outC.edgeChanges)})`);
          check(
            JSON.stringify(outC.edgeChanges.removedSample) ===
              JSON.stringify([
                { from: "BRA-211", to: "BRA-167", kind: "conflict" },
                { from: "BRA-210", to: "BRA-167", kind: "conflict" },
              ]),
            `I removed sample names the two conflict edges (got ${JSON.stringify(outC.edgeChanges.removedSample)})`,
          );
          const graphC = readJson(c.graphPath);
          check(graphC !== null && graphC.nodes.length === 7 && graphC.edges.length === 3, `I changed graph on disk has 7 nodes / 3 edges`);
        }
        // Previous graph missing → the run refuses, writing nothing.
        const inputD = JSON.parse(JSON.stringify(c.input)) as Record<string, any>;
        inputD.run.previousGraphPath = path.join(c.dir, "no-such-graph.json");
        inputD.run.mappingId = "BRA-251-I-previous-missing";
        inputD.run.graphPath = path.join(c.dir, "graph-D.json");
        inputD.run.datedGraphPath = path.join(c.dir, "graph-D-dated.json");
        const outD = driveRun("run-bra251-Id", inputD);
        if (outD) {
          check(outD.verdict === "failed", `I missing previous graph verdict failed (got ${outD.verdict})`);
          check(outD.notes.some((n: string) => /graph: previous graph problem: previous graph file not found/.test(n)), `I note names the missing previous graph (got ${JSON.stringify(outD.notes)})`);
          check(!fs.existsSync(inputD.run.graphPath) && !fs.existsSync(inputD.run.datedGraphPath), `I nothing written on the previous-graph refusal`);
        }
      }
    }

    // ---- Case J: size regression (~1,200-issue fixture queue).
    {
      const manyItems: RankedQueueItem[] = [];
      for (let i = 0; i < 1190; i++) {
        manyItems.push(qitem("BRA-" + (1000 + i), "parked stub " + i, "Low", "parked", [], "unknown", []));
      }
      for (let a = 0; a < 10; a++) {
        manyItems.push(qitem("BRA-2" + String(a).padStart(3, "0"), "ready stub " + a, "Medium", "ready", [], "Area-" + a, []));
      }
      const bigQ: RankedQueue = {
        generatedAt: "2026-11-21T00:00:00.000Z",
        source: "test",
        triageId: "T-big",
        counts: { open: 1200, ready: 10, gatedButSpeculable: 0, blocked: 0, parked: 1190, duplicates: 0, wontFix: 0 },
        items: manyItems,
      };
      const c = buildCase("J-size", bigQ);
      check(fs.statSync(c.queuePath).size > 60000, `J queue file is over the cap regime (got ${fs.statSync(c.queuePath).size} bytes)`);
      const out = driveRun("run-bra251-J", c.input);
      if (out) {
        check(out.verdict === "mapped", `J verdict mapped with 1,200 items (got ${out.verdict}: ${JSON.stringify(out.notes)})`);
        check(out.counts.nodes === 1200 && out.counts.edges === 0, `J graph has 1,200 nodes / 0 edges — parked + unknown never conflict, distinct areas never conflict (got ${JSON.stringify(out.counts)})`);
        check(out.sampleEdges.length === 0, `J sample edges empty — the summary stays small even for a big queue`);
        const graph = readJson(c.graphPath);
        check(graph !== null && graph.nodes.length === 1200, `J graph on disk has 1,200 nodes`);
      }
    }

    // ---- Case K: refusal after the cancel check ran reports
    // cancelChecked true (a GOAL.md failure with a runId present —
    // the check ran, it just did not cancel). Guards the report
    // accuracy: the refused() helper reads the live flag.
    {
      const c = buildCase("K-cancelchecked");
      const cancelStateDir = path.join(c.dir, "cancel-state");
      fs.mkdirSync(cancelStateDir, { recursive: true });
      fs.writeFileSync(
        path.join(cancelStateDir, "queue.json"),
        JSON.stringify([{ runId: "run-bra251-K", status: "queued" }]),
      );
      c.input.project.stateDir = cancelStateDir;
      c.input.run.runId = "run-bra251-K";
      fs.rmSync(c.goalPath);
      const out = driveRun("run-bra251-K", c.input);
      if (out) {
        check(out.verdict === "failed", `K verdict failed (got ${out.verdict})`);
        check(out.cancelChecked === true, `K report says cancelChecked true — the check ran before the GOAL.md failure`);
        check(out.cancelled === false, `K report says not cancelled`);
        check(out.notes.some((n: string) => /graph: GOAL\.md problem: GOAL\.md not found/.test(n)), `K note names the missing GOAL.md (got ${JSON.stringify(out.notes)})`);
        check(!fs.existsSync(c.graphPath) && !fs.existsSync(c.datedGraphPath), `K nothing written`);
      }
    }
  } finally {
    await stopServer();
  }

  console.log("");
  if (FAILURES.length) {
    console.log(`BRA251 FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS bra251 dependency mapping workflow (inventory check, agentts check, pure unit checks, live scratch-tree runs — all through the CLI on direct)");
  return 0;
}

process.exit(await main());
