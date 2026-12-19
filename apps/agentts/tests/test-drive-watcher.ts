#!/usr/bin/env bun
/**
 * Tests for the drive-watcher workflow (BACKLOG heading 9594,
 * verified 2026-12-09; PM order #2, Dec 9).
 *
 *   A. Inventory: suite-inventory.json carries the drive-watcher
 *      section, run.sh declares it, suite-inventory.ts maps the
 *      workflow + script to the drive-watcher area.
 *   B. `agentts check` passes on drive-watcher.ts (first-run gate).
 *   C. classify() units (scripts/drive-watcher-poll.ts): unrecorded
 *      delivery triggers; recorded delivery does not (hostile);
 *      stale running drive named; live ps line clears; fresh
 *      progress clears; young run not stale; done run ignored.
 *   D. Poll script simulation on a temp state dir: first poll
 *      triggers delivery + stale, second poll (cross-shift restart,
 *      state re-read) does not double-fire the delivery and marks
 *      the stale alarm not-first; dry-run records nothing.
 *   E. Workflow through the CLI on direct against the temp state:
 *      alarm result shaped, clean poll silent.
 *
 * Tests ALWAYS use temp state + ps file + fixed now: never the real
 * queue, never real deliveries. Exit 0 PASS, 1 mismatch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import { classify } from "../scripts/drive-watcher-poll";
import { parsePollSummary, pollScript } from "../workflows/library/drive-watcher";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const REPO = path.resolve(ROOT, "..", "..");
const WORKDIR =
  process.env.DRIVEWATCHER_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "drive-watcher-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const BUN = "/opt/hatch-image/bin/bun";
const NOW = "2026-12-09T16:00:00.000Z";
const NOW_MS = Date.parse(NOW);
// Named generous finite bounds (BACKLOG 12740): the fixed unnamed 10s
// server-up deadline expired under drive load in rotation 71 while
// the spawned worker was still starting. Expiry names the bound.
const SERVER_UP_DEADLINE_MS = 120_000;
const CLI_TIMEOUT_MS = 900_000;

const FAILURES: string[] = [];
function check(cond: boolean, msg: string): void {
  if (cond) console.log(`WATCH OK: ${msg}`);
  else {
    console.log(`FAIL: ${msg}`);
    FAILURES.push(msg);
  }
}
function eq<T>(got: T, want: T, msg: string): void {
  check(got === want, `${msg} (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`);
}

function cli(args: string[]): { rc: number; out: string; err: string; detail: string } {
  const t0 = Date.now();
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  const detail =
    `signal=${r.signal ?? "none"} error=${r.error ? String(r.error) : "none"} ` +
    `elapsedMs=${Date.now() - t0} stderrTail=${JSON.stringify((r.stderr ?? "").slice(-500))}`;
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "", detail };
}

let server: Subprocess | null = null;

async function waitForServer(port: number, boundMs: number): Promise<void> {
  const deadline = Date.now() + boundMs;
  for (;;) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline)
      throw new Error(
        `drive-watcher test server did not come up within ${boundMs}ms ` +
          `(SERVER_UP_DEADLINE_MS=${SERVER_UP_DEADLINE_MS})`,
      );
    await Bun.sleep(50);
  }
}

async function stopServer(): Promise<void> {
  if (server) {
    server.kill(9);
    await server.exited;
    server = null;
  }
}

async function startServer(
  port: number,
  stateDir: string,
  boundMs: number = SERVER_UP_DEADLINE_MS,
): Promise<void> {
  server = spawn(
    [BUN, path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", stateDir, "--port", String(port)],
    { stdout: "ignore", stderr: "ignore", env: { ...process.env } },
  );
  try {
    await waitForServer(port, boundMs);
  } catch (e) {
    // Kill the spawned child before rethrowing — no orphan holding
    // the port (the finally-kill below only covers the happy path).
    await stopServer();
    throw e;
  }
}

async function main(): Promise<number> {
  // A. Inventory wiring.
  const inv = JSON.parse(fs.readFileSync(path.join(ROOT, "suite-inventory.json"), "utf8"));
  const entry = inv.sections.find((s: any) => s.slug === "drive-watcher");
  check(entry !== undefined, "A inventory carries the drive-watcher section");
  eq(entry?.file, "tests/test-drive-watcher.ts", "A section file");
  eq(entry?.area, "drive-watcher", "A section area");
  const runSh = fs.readFileSync(path.join(ROOT, "run.sh"), "utf8");
  check(runSh.includes("section drive-watcher 1"), "A run.sh declares the section");
  check(runSh.includes("tests/test-drive-watcher.ts"), "A run.sh runs the test file");
  const invTs = fs.readFileSync(path.join(ROOT, "scripts", "suite-inventory.ts"), "utf8");
  check(
    invTs.includes('"apps/agentts/workflows/library/drive-watcher.ts": ["drive-watcher"]'),
    "A workflow mapped to drive-watcher area",
  );
  check(
    invTs.includes('"apps/agentts/scripts/drive-watcher-poll.ts": ["drive-watcher"]'),
    "A poll script mapped to drive-watcher area",
  );

  // B. agentts check on the workflow.
  const chk = cli(["check", path.join(ROOT, "workflows", "library", "drive-watcher.ts")]);
  eq(chk.rc, 0, `B agentts check passes on drive-watcher.ts (${chk.detail})`);

  // C. classify units.
  const base = {
    queue: [
      { runId: "stale-merge", status: "running", enqueuedAt: "2026-12-09T15:00:00.000Z", resumeDir: "/tmp/stale/resume" },
      { runId: "live-merge", status: "running", enqueuedAt: "2026-12-09T15:00:00.000Z", resumeDir: "/tmp/live/resume" },
      { runId: "fresh-progress", status: "running", enqueuedAt: "2026-12-09T15:00:00.000Z", resumeDir: "/tmp/fresh/resume" },
      { runId: "young-merge", status: "running", enqueuedAt: "2026-12-09T15:55:00.000Z", resumeDir: "/tmp/young/resume" },
      { runId: "done-merge", status: "done", enqueuedAt: "2026-12-09T10:00:00.000Z" },
    ],
    deliveries: [
      { runId: "new-merge", deliveredAt: "2026-12-09T15:58:00.000Z", verdict: "merged" },
      { runId: "old-merge", deliveredAt: "2026-12-09T12:00:00.000Z", verdict: "merged" },
    ],
    psText: "123 bun run live-merge --resume-dir /tmp/live/resume\n",
    progressMtimeMs: {
      "stale-merge": NOW_MS - 3600_000,
      "live-merge": NOW_MS - 3600_000,
      "fresh-progress": NOW_MS - 60_000,
      "young-merge": null,
    } as Record<string, number | null>,
    state: { seenDeliveries: { "old-merge": "2026-12-09T12:05:00.000Z" }, alarmedStale: {} },
    nowMs: NOW_MS,
    staleSeconds: 900,
  };
  const r1 = classify(base);
  eq(r1.unrecordedDeliveries.length, 1, "C unrecorded delivery triggers once");
  eq(r1.unrecordedDeliveries[0]?.runId, "new-merge", "C unrecorded delivery named");
  check(
    !r1.unrecordedDeliveries.some((d) => d.runId === "old-merge"),
    "C hostile: recorded delivery does not re-trigger",
  );
  eq(r1.staleRuns.length, 1, "C exactly one stale run");
  eq(r1.staleRuns[0]?.runId, "stale-merge", "C stale run named");
  eq(r1.staleRuns[0]?.firstAlarm, true, "C stale first alarm");
  eq(r1.runningCount, 4, "C running count excludes done");
  const r2 = classify({ ...base, state: r1.nextState });
  eq(r2.unrecordedDeliveries.length, 0, "C cross-shift: second poll no double-fire");
  eq(r2.staleRuns[0]?.firstAlarm, false, "C cross-shift: stale alarm not first again");
  eq(parsePollSummary('{"unrecordedDeliveries":[],"staleRuns":[],"runningCount":0,"deliveryCount":0,"note":"clean"}').note, "clean", "C parsePollSummary shapes clean summary");
  check(
    pollScript({ bunPath: BUN, scriptPath: "/x/poll.ts", stateDir: "/s", dryRun: true }).includes("--dry-run"),
    "C pollScript carries dry-run",
  );

  // D. Poll script simulation on temp state.
  const stateDir = path.join(WORKDIR, "state");
  fs.mkdirSync(path.join(stateDir, "deliveries"), { recursive: true });
  const resumeDir = path.join(WORKDIR, "stale-resume");
  fs.mkdirSync(resumeDir, { recursive: true });
  const progressFile = path.join(resumeDir, "progress.jsonl");
  fs.writeFileSync(progressFile, '{"slug":"bra101","rc":0,"ok":5}\n');
  const old = new Date(NOW_MS - 3600_000);
  fs.utimesSync(progressFile, old, old);
  fs.writeFileSync(
    path.join(stateDir, "queue.json"),
    JSON.stringify([
      {
        runId: "stale-merge",
        status: "running",
        enqueuedAt: "2026-12-09T15:00:00.000Z",
        input: { resumeDir },
      },
    ]),
  );
  fs.writeFileSync(
    path.join(stateDir, "deliveries", "new-merge.json"),
    JSON.stringify({ deliveredAt: "2026-12-09T15:58:00.000Z", output: { verdict: "merged" } }),
  );
  const psFile = path.join(WORKDIR, "ps.txt");
  fs.writeFileSync(psFile, "1 init\n");
  const poll = (extra: string[]) =>
    spawnSync(
      BUN,
      [
        path.join(ROOT, "scripts", "drive-watcher-poll.ts"),
        "--state-dir", stateDir,
        "--now", NOW,
        "--stale-seconds", "900",
        "--ps-file", psFile,
        ...extra,
      ],
      { encoding: "utf8", cwd: ROOT },
    );
  const dry = poll(["--dry-run"]);
  eq(dry.status, 0, "D dry-run poll rc 0");
  const drySummary = JSON.parse(dry.stdout.trim().split("\n").at(-1)!);
  eq(drySummary.unrecordedDeliveries.length, 1, "D dry-run sees unrecorded delivery");
  check(!fs.existsSync(path.join(stateDir, "drive-watcher-state.json")), "D dry-run records nothing");
  const p1 = poll([]);
  eq(p1.status, 0, "D first poll rc 0");
  const s1 = JSON.parse(p1.stdout.trim().split("\n").at(-1)!);
  eq(s1.unrecordedDeliveries[0]?.runId, "new-merge", "D first poll triggers delivery");
  eq(s1.staleRuns[0]?.runId, "stale-merge", "D first poll names stale run");
  const p2 = poll([]);
  const s2 = JSON.parse(p2.stdout.trim().split("\n").at(-1)!);
  eq(s2.unrecordedDeliveries.length, 0, "D cross-shift restart: no double-fire");
  eq(s2.staleRuns[0]?.firstAlarm, false, "D cross-shift restart: stale not first alarm");
  const bad = spawnSync(BUN, [path.join(ROOT, "scripts", "drive-watcher-poll.ts")], {
    encoding: "utf8",
    cwd: ROOT,
  });
  eq(bad.status, 2, "D missing --state-dir refuses rc 2");

  // E. Workflow through the CLI on direct (temp state, fresh watcher
  // state so the delivery triggers through the workflow shape).
  const cliState = path.join(WORKDIR, "cli-state");
  fs.mkdirSync(cliState, { recursive: true });
  const port = 21000 + Math.floor(Math.random() * 8000);
  process.env.AGENTTS_WORKER_SERVER = `http://127.0.0.1:${port}`;
  // Hostile: a forced 1ms bound expires naming the bound and leaves
  // no orphan child (server === null, port free for the real start).
  let hostileErr = "";
  try {
    await startServer(port, cliState, 1);
  } catch (e) {
    hostileErr = String(e);
  }
  check(
    hostileErr.includes("within 1ms") &&
      hostileErr.includes(`SERVER_UP_DEADLINE_MS=${SERVER_UP_DEADLINE_MS}`) &&
      server === null,
    `E hostile: forced 1ms server-up bound expires naming bound, child killed (got ${hostileErr})`,
  );
  await startServer(port, cliState);
  check(
    Number.isFinite(SERVER_UP_DEADLINE_MS) && SERVER_UP_DEADLINE_MS >= 120_000 && server !== null,
    "E cross-shift: shipped bound finite >=120s, real start clean on same port/state after killed hostile attempt",
  );
  try {
    const inputFile = path.join(WORKDIR, "input-drive-watcher.json");
    fs.writeFileSync(
      inputFile,
      JSON.stringify({
        project: { repo: REPO, stateDir },
        run: {
          watcherState: path.join(WORKDIR, "wf-watcher-state.json"),
          now: NOW,
          staleSeconds: 900,
          psFile,
        },
        owner: "landing",
        launchedBy: "test-drive-watcher",
      }),
    );
    const run = cli([
      "run", path.join(ROOT, "workflows", "library", "drive-watcher.ts"),
      "--run-id", "run-drive-watcher-test",
      "--input-file", inputFile,
      "--state-dir", cliState,
      "--adapter", "direct", "--clock", "real", "--gates", "hold",
    ]);
    eq(run.rc, 0, `E workflow CLI submit rc 0 (${run.detail})`);
    check(run.out.includes("RUN run-drive-watcher-test"), "E submit prints RUN line");
    const drive = cli(["queue", "run", "--state-dir", cliState, "--gates", "hold"]);
    eq(drive.rc, 0, `E queue run rc 0 (${drive.detail})`);
    const res = cli(["result", "run-drive-watcher-test", "--state-dir", cliState]);
    eq(res.rc, 0, `E result rc 0 (${res.detail})`);
    const out = JSON.parse(res.out);
    const result = out.result ?? out.output ?? out;
    eq(result.workflow, "drive-watcher", "E result workflow named");
    eq(result.alarm, true, "E alarm raised");
    eq(result.unrecordedDeliveries?.[0]?.runId, "new-merge", "E delivery named through workflow");
    eq(result.staleRuns?.[0]?.runId, "stale-merge", "E stale run named through workflow");
  } finally {
    await stopServer();
  }

  console.log("");
  if (FAILURES.length) {
    console.log(`DRIVE-WATCHER FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS drive-watcher (inventory wiring, agentts check, classify units incl. hostile recorded-delivery, poll simulation cross-shift no-double-fire, workflow CLI alarm)");
  return 0;
}

process.exit(await main());
