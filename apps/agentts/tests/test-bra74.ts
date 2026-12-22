// BRA-74: G1 + G11 + G14 — resume from last blob, durable sleep, adapter timeout.
//
// Proves, end to end through the CLI (fresh processes, real C host, real on-disk state):
//   A. G1 in-process: the C host is SIGKILLed mid-slice (resume slice, after the exec trap was
//      dispatched). The run resumes from its last intact blob and completes — the exec is NOT
//      re-dispatched (the BRA-75 journal check re-delivers its recorded answer) and the busy
//      loop re-executes from the blob. The journal carries host-crash + host-crash-resumed.
//   B. G1 repair: a run whose registry records a C-host crash (rc 1, no lifecycle event) is
//      re-queued by `queue repair` (not failed, not left-running) and completes on re-drive.
//   C. G11 + gap #3 durable timer: the sleep deadline is recorded durably at dispatch
//      (sleep-deadline + timer-held events, wakeAt on the queue entry); the drive RETURNS
//      held instead of blocking, a not-yet-due drive skips the run by name, and the due
//      drive fires the timer once and completes. Deadline/held events are recorded once.
//   D. G14 adapter timeout: deriveJobTimeoutMs exceeds leaseMs x maxAttempts, and the muse
//      adapter derives its job timeout from the server's /health — a never-settling job fails
//      with JobTimeout in ~lease x attempts + margin, not after the old fixed 600s default.
//   E. G1 first slice: the C host is SIGKILLed mid-slice on the FIRST slice (no blob yet).
//      startRunFrom retries the run from scratch and it completes.
//
// The C host is killed by finding the drive child's durablets child (ps --ppid) and SIGKILLing
// it once. The busy loop (~80M iterations, ~4.5s in QuickJS on this VM — calibrated) keeps the
// slice alive long enough for the kill to land. Killing the C host is a real crash: spawnSync
// returns status null, the host sees rc 1 with no lifecycle event, and the G1 path engages.

import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import { deriveJobTimeoutMs } from "../plugins/muse/src/muse-adapter";
import { Host } from "../src/host";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const PORT = Number(process.env.AGENTTS_BRA74_TEST_PORT ?? String(21000 + Math.floor(Math.random() * 9000)));
const SERVER_URL = `http://127.0.0.1:${PORT}`;

const WORKDIR = process.env.BRA74_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra74-"));
const STATE_DIR = path.join(WORKDIR, "state");
fs.mkdirSync(STATE_DIR, { recursive: true });

// Busy-loop iterations for the crash workflows (~4.5s per slice in QuickJS — calibrated;
// the kill window is the whole loop, so the parent polls every 50ms and lands well inside it).
const LOOP_ITERATIONS = 80_000_000;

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

async function waitFor(
  cond: () => boolean | Promise<boolean>,
  timeoutMs: number,
  what: string,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cond()) return true;
    await sleep(100);
  }
  fail(`timeout waiting for: ${what}`);
  return false;
}

function cli(args: string[], env: Record<string, string> = {}): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

/** Drive a run in a child process (this process must stay free to kill the C host). */
function driveChild(args: string[], env: Record<string, string> = {}): Subprocess {
  return spawn([BUN, path.join(ROOT, "src", "cli.ts"), ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...env },
  });
}

function readJournal(runId: string): any[] {
  const p = path.join(STATE_DIR, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs
    .readFileSync(p, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function readQueue(): any[] {
  const p = path.join(STATE_DIR, "queue.json");
  if (!fs.existsSync(p)) return [];
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return [];
  }
}
function queueStatus(runId: string): string | null {
  return readQueue().find((e) => e.runId === runId)?.status ?? null;
}

function markerLines(file: string): number {
  if (!fs.existsSync(file)) return 0;
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length;
}

function getResult(runId: string): any | null {
  const r = cli(["result", runId, "--state-dir", STATE_DIR]);
  if (r.rc !== 0) return null;
  try {
    return JSON.parse(r.out);
  } catch {
    return null;
  }
}
function getResultError(runId: string): string {
  const r = cli(["result", runId, "--state-dir", STATE_DIR]);
  return (r.err || r.out || "").trim();
}

function trapDispatches(runId: string, trapId: string): any[] {
  return readJournal(runId).filter((e) => e.event === "trap-dispatch" && e.trapId === trapId);
}
function trapDispatched(runId: string, trapId: string): any[] {
  return readJournal(runId).filter((e) => e.event === "trap-dispatched" && e.trapId === trapId);
}
function readOut(runId: string): string {
  const p = path.join(STATE_DIR, "slices", `${runId}.out`);
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
}

function writeInput(name: string, input: unknown): string {
  const p = path.join(WORKDIR, name);
  fs.writeFileSync(p, JSON.stringify(input));
  return p;
}

function submit(workflow: string, runId: string, input: unknown, adapter = "direct"): string {
  const inputFile = writeInput(`${runId}.input.json`, input);
  const r = cli(["run", workflow, "--run-id", runId, "--input-file", inputFile, "--adapter", adapter, "--state-dir", STATE_DIR]);
  check(r.rc === 0 && r.out.includes(`RUN ${runId}`), `SUBMIT OK: ${runId} submitted (rc ${r.rc})`);
  return runId;
}

/** The drive child's durablets child PIDs (the C host processes it spawned). */
function hostChildPids(proc: Subprocess): number[] {
  if (proc.pid === undefined) return [];
  const r = spawnSync("ps", ["--ppid", String(proc.pid), "-o", "pid=,args="], { encoding: "utf8" });
  const pids: number[] = [];
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(.*)$/);
    if (m && m[2].includes("durablets")) pids.push(Number(m[1]));
  }
  return pids;
}

/** SIGKILL the drive child's C host once (the currently-running slice), polling until it appears.
 * Returns the killed pid, or null when no C host appeared within the timeout. Kills exactly once:
 * the re-drive after a G1 resume spawns a new C host that must NOT be killed. */
async function killHostChildOnce(proc: Subprocess, timeoutMs = 15_000): Promise<number | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pids = hostChildPids(proc);
    if (pids.length) {
      try {
        process.kill(pids[0], "SIGKILL");
      } catch {
        /* already gone */
      }
      return pids[0];
    }
    await sleep(50);
  }
  return null;
}

async function waitExit(proc: Subprocess, timeoutMs: number, what: string): Promise<number | null> {
  const exited = await waitFor(() => proc.exitCode !== null, timeoutMs, what);
  if (!exited) {
    try {
      proc.kill("SIGKILL");
    } catch {
      /* already dead */
    }
    return null;
  }
  return proc.exitCode;
}

// ------------------------------------------------------------ A. G1 resume-slice crash
async function testResumeSliceCrash(): Promise<void> {
  console.log("\n=== A. G1: C host killed mid-slice (resume) — run resumes from its last blob ===");
  const runId = "bra74-a";
  const trapId = "bra74-a/trap-0";
  const marker = path.join(WORKDIR, "bra74-a.marker");
  const inputFile = writeInput("bra74-a-input.json", { markerFile: marker, iterations: LOOP_ITERATIONS });
  const driveProc = driveChild([
    "run",
    path.join(ROOT, "tests", "workflows", "workflow-bra74-crash.ts"),
    "--run-id",
    runId,
    "--input-file",
    inputFile,
    "--wait",
    "--adapter",
    "direct",
    "--state-dir",
    STATE_DIR,
  ]);
  try {
    // Wait for the exec trap to be dispatched (the resume slice starts right after), then kill
    // the C host mid-loop. The loop lasts ~4.5s; the poll lands well inside it.
    const dispatched = await waitFor(
      () => trapDispatched(runId, trapId).length >= 1,
      20_000,
      `exec ${trapId} dispatched`,
    );
    if (!dispatched) return;
    const killed = await killHostChildOnce(driveProc);
    check(killed !== null, `A KILL OK: C host (pid ${killed}) SIGKILLed mid-slice during the resume`);
    const rc = await waitExit(driveProc, 60_000, "drive child exits after the G1 resume");
    check(rc === 0, `A DRIVE OK: drive child exited 0 after the crash + resume (got ${rc})`);
    const out = getResult(runId);
    check(
      out?.marker === "bra74-crash" && out?.looped === true && out?.count === LOOP_ITERATIONS,
      `A RESULT OK: run completed with the loop run to the end (got ${JSON.stringify(out)})`,
    );
    check(queueStatus(runId) === "done", `A QUEUE OK: ${runId} done (got ${queueStatus(runId)})`);
    const crashes = readJournal(runId).filter((e) => e.event === "host-crash");
    check(crashes.length === 1, `A JOURNAL OK: exactly one host-crash event (got ${crashes.length})`);
    check(
      crashes[0]?.slice === "resume" && crashes[0]?.signal === "SIGKILL",
      `A JOURNAL OK: host-crash is the resume slice, signal SIGKILL (got ${JSON.stringify(crashes[0])?.slice(0, 200)})`,
    );
    const resumed = readJournal(runId).filter((e) => e.event === "host-crash-resumed");
    check(resumed.length === 1, `A JOURNAL OK: exactly one host-crash-resumed event (got ${resumed.length})`);
    check(
      resumed[0]?.trapId === trapId,
      `A JOURNAL OK: host-crash-resumed names the exec trap ${trapId} (got ${resumed[0]?.trapId})`,
    );
    check(trapDispatches(runId, trapId).length === 1, `A DEDUPE OK: exec dispatched exactly once (got ${trapDispatches(runId, trapId).length})`);
    check(trapDispatched(runId, trapId).length === 1, `A DEDUPE OK: exactly one trap-dispatched (got ${trapDispatched(runId, trapId).length})`);
    check(markerLines(marker) === 1, `A MARKER OK: exec ran exactly once (got ${markerLines(marker)} line(s))`);
    check(
      readOut(runId).includes(`loop-done: ${LOOP_ITERATIONS}`),
      `A OUT OK: the loop ran to the end in the re-drive (loop-done ${LOOP_ITERATIONS} in .out)`,
    );
  } finally {
    try {
      driveProc.kill("SIGKILL");
    } catch {
      /* already dead */
    }
  }
}

// ------------------------------------------------------------ B. G1 repair path
async function testRepairAfterCrash(): Promise<void> {
  console.log("\n=== B. G1: registry records a C-host crash (rc 1) — repair re-queues, run completes ===");
  const runId = "bra74-b";
  const trapId = "bra74-b/trap-0";
  const marker = path.join(WORKDIR, "bra74-b.marker");
  submit(path.join(ROOT, "tests", "workflows", "workflow-bra72-exec.ts"), runId, {
    markerFile: marker,
    sleepMs: 2000,
  });
  // Strand it: drive in a child, wait for the exec to dispatch (marker written — the run is
  // suspended with a registry entry rc 2 and a blob on disk), then SIGKILL the driver.
  const child = driveChild(["queue", "run", "--adapter", "direct", "--state-dir", STATE_DIR]);
  try {
    const flipped = await waitFor(() => queueStatus(runId) === "running", 10_000, `${runId} entry -> running`);
    check(flipped, `B STRAND OK: ${runId} entry flipped to running before the kill`);
    const dispatched = await waitFor(() => markerLines(marker) >= 1, 10_000, `${runId} marker written (exec dispatched)`);
    check(dispatched, `B STRAND OK: ${runId} exec dispatched (marker written) before the kill`);
    child.kill(9);
    await child.exited;
    check(queueStatus(runId) === "running", `B STRAND OK: ${runId} entry still "running" after the kill`);
  } finally {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already dead */
    }
  }
  // Simulate the recorded C-host crash: the registry entry's rc becomes 1 (the slice crashed,
  // no lifecycle event — the journal has none). The blob stays on disk.
  const regPath = path.join(STATE_DIR, "runs", `${runId}.json`);
  check(fs.existsSync(regPath), `B SETUP OK: registry file exists for ${runId} before the rc edit`);
  const reg = JSON.parse(fs.readFileSync(regPath, "utf8"));
  check(reg.rc === 2, `B SETUP OK: registry rc is 2 (suspended) before the edit (got ${reg.rc})`);
  reg.rc = 1;
  fs.writeFileSync(regPath, JSON.stringify(reg, null, 2));
  check(
    JSON.parse(fs.readFileSync(regPath, "utf8")).rc === 1,
    `B SETUP OK: registry rc edited to 1 (recorded C-host crash)`,
  );
  check(
    fs.existsSync(path.join(STATE_DIR, "blobs", `${runId}.snap`)),
    `B SETUP OK: snapshot blob on disk for ${runId}`,
  );
  const repair = cli(["queue", "repair", "--state-dir", STATE_DIR]);
  check(repair.rc === 0, `B REPAIR OK: queue repair exited 0 (got ${repair.rc})`);
  check(
    repair.out.includes(`REPAIR ${runId}: running -> queued`) && repair.out.includes("C-host crash"),
    `B REPAIR OK: repair re-queued the crashed run (out: ${repair.out.trim().slice(0, 300)})`,
  );
  const r = cli(["queue", "run", "--adapter", "direct", "--state-dir", STATE_DIR]);
  check(r.rc === 0, `B DRIVE OK: queue run exited 0 (got ${r.rc})`);
  const out = getResult(runId);
  check(
    out?.exitCode === 0 && typeof out?.stdout === "string" && out.stdout.includes("done"),
    `B RESULT OK: run completed with the exec output (got ${JSON.stringify(out)?.slice(0, 200)})`,
  );
  check(queueStatus(runId) === "done", `B QUEUE OK: ${runId} done (got ${queueStatus(runId)})`);
  // The first dispatch never completed (driver killed mid-exec), so the re-drive re-dispatches
  // it — the exec is not idempotent, and the re-run is visible (2 marker lines, 2 dispatches
  // with the second marked redispatched), not silent.
  check(markerLines(marker) === 2, `B MARKER OK: exec ran twice — once per dispatch attempt (got ${markerLines(marker)})`);
  check(trapDispatches(runId, trapId).length === 2, `B JOURNAL OK: two trap-dispatch events (got ${trapDispatches(runId, trapId).length})`);
  check(
    trapDispatches(runId, trapId)[1]?.redispatched === true,
    `B JOURNAL OK: second trap-dispatch is redispatched`,
  );
  check(trapDispatched(runId, trapId).length === 1, `B JOURNAL OK: exactly one trap-dispatched (got ${trapDispatched(runId, trapId).length})`);
}

// ------------------------------------------------------------ C. G11 + gap #3 durable timer
async function testSleepDeadline(): Promise<void> {
  console.log("\n=== C. G11/gap#3: sleep suspends on a durable timer — drive returns held, due drive fires once ===");
  const runId = "bra74-c";
  const trapId = "bra74-c/trap-0";
  const sleepMs = 4000;
  submit(path.join(ROOT, "tests", "workflows", "workflow-bra75-sleep.ts"), runId, { sleepMs });
  const t0 = Date.now();
  const drive = cli(["queue", "run", "--clock", "real", "--state-dir", STATE_DIR]);
  check(drive.rc === 0, `C DRIVE OK: queue run exited 0 (got ${drive.rc})`);
  check(queueStatus(runId) === "held", `C HOLD OK: ${runId} held on its timer, not done/failed (got ${queueStatus(runId)})`);
  const entry = readQueue().find((e) => e.runId === runId);
  const wakeAtMs = entry?.timerHold?.wakeAtMs;
  check(
    typeof wakeAtMs === "number" && wakeAtMs > Date.now(),
    `C WAKEAT OK: queue entry persists a future wakeAt (got ${entry?.timerHold?.wakeAt}) — the drive returned before it, non-blocking`,
  );
  check(drive.out.includes(`held ${runId}`) && drive.out.includes("wakeAt="), `C NAMED OK: queue run names the held run + wakeAt`);
  const trapEv = readJournal(runId).find((e) => e.event === "trap" && e.trapId === trapId);
  const deadlines = readJournal(runId).filter((e) => e.event === "sleep-deadline" && e.trapId === trapId);
  check(deadlines.length === 1, `C DEADLINE OK: exactly one sleep-deadline event (got ${deadlines.length})`);
  const deadlineMs = deadlines[0]?.deadlineMs;
  const trapWall = Date.parse(trapEv?.wallTs ?? "");
  check(
    typeof deadlineMs === "number" && Math.abs(deadlineMs - trapWall - sleepMs) < 5,
    `C DEADLINE OK: deadline is the trap wallTs + ${sleepMs}ms (deadlineMs ${deadlineMs}, trap wallTs ${trapEv?.wallTs})`,
  );
  check(wakeAtMs === deadlineMs, `C WAKEAT OK: wakeAt is the recorded deadline (wakeAtMs ${wakeAtMs}, deadlineMs ${deadlineMs})`);
  const heldEvs = readJournal(runId).filter((e) => e.event === "timer-held" && e.trapId === trapId);
  check(heldEvs.length === 1 && heldEvs[0]?.wakeAtMs === deadlineMs, `C JOURNAL OK: one timer-held event carrying the wakeAt`);
  check(
    readJournal(runId).filter((e) => e.event === "timer-fired" && e.trapId === trapId).length === 0,
    `C JOURNAL OK: no timer-fired before the timer is due`,
  );
  // Not yet due: a fresh drive skips the run BY NAME and changes nothing.
  const skip = cli(["queue", "run", "--clock", "real", "--state-dir", STATE_DIR]);
  check(skip.rc === 0, `C SKIP OK: not-yet-due queue run exited 0 (got ${skip.rc})`);
  check(
    skip.out.includes(`timer-held ${runId}`) && skip.out.includes("skipped, not yet due"),
    `C SKIP OK: the skipped run is named with its wakeAt (got ${skip.out.slice(0, 200)})`,
  );
  check(queueStatus(runId) === "held", `C SKIP OK: still held after the skip (got ${queueStatus(runId)})`);
  check(
    readJournal(runId).filter((e) => e.event === "timer-fired" && e.trapId === trapId).length === 0,
    `C SKIP OK: the skip did not fire the timer early`,
  );
  // Due: wait out the remainder, drive again — fires once, completes.
  await sleep(Math.max(0, (wakeAtMs ?? Date.now()) - Date.now()) + 100);
  const rec = cli(["queue", "run", "--clock", "real", "--state-dir", STATE_DIR]);
  check(rec.rc === 0, `C RECOVER OK: due queue run exited 0 (got ${rec.rc})`);
  if (rec.rc !== 0) fail(`C RECOVER ERR: ${rec.err.slice(0, 300)}`);
  check(queueStatus(runId) === "done", `C QUEUE OK: ${runId} done after the due drive (got ${queueStatus(runId)})`);
  const out = getResult(runId);
  check(out?.sleptMs === sleepMs, `C RESULT OK: run completed with sleptMs ${sleepMs} (got ${JSON.stringify(out)})`);
  check(
    readJournal(runId).filter((e) => e.event === "sleep-deadline" && e.trapId === trapId).length === 1,
    `C DEADLINE OK: still exactly one sleep-deadline after firing — the re-dispatch reused it`,
  );
  check(
    readJournal(runId).filter((e) => e.event === "timer-held" && e.trapId === trapId).length === 1,
    `C JOURNAL OK: still exactly one timer-held after firing`,
  );
  check(
    readJournal(runId).filter((e) => e.event === "timer-fired" && e.trapId === trapId).length === 1,
    `C FIRED OK: exactly one timer-fired`,
  );
  check(Date.now() - t0 >= sleepMs, `C TIMING OK: the full sleep elapsed across drives (${Date.now() - t0}ms >= ${sleepMs}ms) — not skipped`);
}

// ------------------------------------------------------------ D. G14 adapter timeout
let serverProc: Subprocess | null = null;

async function http(pathname: string): Promise<{ status: number; body: any }> {
  try {
    const r = await fetch(`${SERVER_URL}${pathname}`);
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

async function startServer(leaseMs: number, maxAttempts: number): Promise<void> {
  serverProc = spawn(
    [
      BUN,
      path.join(ROOT, "src", "agentts-worker.ts"),
      "--state-dir",
      STATE_DIR,
      "--port",
      String(PORT),
      "--lease-ms",
      String(leaseMs),
      "--max-attempts",
      String(maxAttempts),
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const up = await waitFor(async () => {
    const r = await http("/health");
    return r.status === 200 && r.body?.ok === true;
  }, 15_000, "worker server /health");
  if (!up) throw new Error("worker server did not come up");
}

async function testAdapterTimeout(): Promise<void> {
  console.log("\n=== D. G14: adapter timeout derived from the server settle time ===");
  // Unit: the derivation itself. Default lease 300s x 3 attempts + 60s margin = 960s.
  check(deriveJobTimeoutMs(300_000, 3) === 960_000, `D UNIT OK: deriveJobTimeoutMs(300000, 3) is 960000 (got ${deriveJobTimeoutMs(300_000, 3)})`);
  check(deriveJobTimeoutMs(300_000, 3, 0) === 900_000, `D UNIT OK: deriveJobTimeoutMs(300000, 3, 0) is 900000 (got ${deriveJobTimeoutMs(300_000, 3, 0)})`);
  check(deriveJobTimeoutMs(200, 2, 500) === 900, `D UNIT OK: deriveJobTimeoutMs(200, 2, 500) is 900 (got ${deriveJobTimeoutMs(200, 2, 500)})`);
  check(
    deriveJobTimeoutMs(200, 2, 500) > 200 * 2,
    `D UNIT OK: derived timeout exceeds lease x attempts (900 > 400)`,
  );
  // Behavioral: a server with lease 200ms x 2 attempts settles in 400ms; with a 500ms margin the
  // adapter's derived timeout is 900ms. A job with no worker is never picked up and never
  // settles — the adapter must fail it with JobTimeout in ~900ms, not after the old 600s default.
  // The drive runs in a child with a 15s test-side bound, so a non-firing timeout fails the test
  // instead of hanging it for 10 minutes.
  const leaseMs = 200;
  const maxAttempts = 2;
  const marginMs = 500;
  const derivedMs = leaseMs * maxAttempts + marginMs;
  await startServer(leaseMs, maxAttempts);
  const health = await http("/health");
  check(
    health.body?.leaseMs === leaseMs && health.body?.maxAttempts === maxAttempts,
    `D SERVER OK: /health reports lease ${health.body?.leaseMs}ms x ${health.body?.maxAttempts} attempts`,
  );
  const runId = "bra74-d";
  const inputFile = writeInput("bra74-d-input.json", { sleepMs: 1000 });
  const t0 = Date.now();
  const driveProc = driveChild(
    [
      "run",
      path.join(ROOT, "tests", "workflows", "workflow-bra74-job-never.ts"),
      "--run-id",
      runId,
      "--input-file",
      inputFile,
      "--wait",
      "--adapter",
      "muse",
      "--state-dir",
      STATE_DIR,
    ],
    { AGENTTS_WORKER_SERVER: SERVER_URL, AGENTTS_MUSE_SETTLE_MARGIN_MS: String(marginMs) },
  );
  const rc = await waitExit(driveProc, 15_000, "drive child fails with JobTimeout");
  const driveMs = Date.now() - t0;
  check(rc === 1, `D DRIVE OK: drive child exited 1 (JobTimeout fails the run) (got ${rc})`);
  check(
    driveMs < 15_000,
    `D TIMING OK: drive finished in ${driveMs}ms — the derived ~${derivedMs}ms timeout fired, not the old 600s default`,
  );
  const err = getResultError(runId);
  check(err.includes("JobTimeout"), `D ERROR OK: result error names JobTimeout (got ${err.slice(0, 300)})`);
  check(
    err.includes(`${derivedMs}ms`) && err.includes(`${leaseMs * maxAttempts}ms`),
    `D ERROR OK: error names the derived timeout ${derivedMs}ms and the settle time ${leaseMs * maxAttempts}ms (got ${err.slice(0, 300)})`,
  );
  const failedEv = readJournal(runId).find((e) => e.event === "lifecycle" && e.lifecycle === "failed");
  check(
    typeof failedEv?.error === "string" && failedEv.error.includes("JobTimeout"),
    `D JOURNAL OK: lifecycle failed event carries the JobTimeout error`,
  );
  check(queueStatus(runId) === "failed", `D QUEUE OK: ${runId} failed (got ${queueStatus(runId)})`);
}

// ------------------------------------------------------------ E. G1 first-slice crash
async function testFirstSliceCrash(): Promise<void> {
  console.log("\n=== E. G1: C host killed mid-slice on the FIRST slice (no blob yet) — run retried from scratch ===");
  const runId = "bra74-e";
  const marker = path.join(WORKDIR, "bra74-e.marker");
  submit(path.join(ROOT, "tests", "workflows", "workflow-bra74-firstcrash.ts"), runId, {
    markerFile: marker,
    iterations: LOOP_ITERATIONS,
  });
  const driveProc = driveChild(["queue", "run", "--adapter", "direct", "--state-dir", STATE_DIR]);
  try {
    // Kill the C host as soon as it appears — the first slice's loop lasts ~4.5s, so the kill
    // lands mid-slice. (The drive does extraction first, so the C host appears ~1–2s in.)
    const killed = await killHostChildOnce(driveProc);
    check(killed !== null, `E KILL OK: C host (pid ${killed}) SIGKILLed mid-slice during the first slice`);
    const rc = await waitExit(driveProc, 60_000, "drive child exits after the first-slice retry");
    // queue run returns 1 when ANY entry in the queue is failed — bra74-d (scenario D) is still
    // failed in this shared queue, so the exit code alone does not prove this drive. Assert
    // instead that bra74-d is the ONLY failed entry: this drive itself succeeded.
    const failedEntries = readQueue().filter((e) => e.status === "failed").map((e) => e.runId);
    check(
      rc === 0 || (rc === 1 && failedEntries.length === 1 && failedEntries[0] === "bra74-d"),
      `E DRIVE OK: queue run exit reflects only the earlier failed bra74-d (got rc ${rc}, failed: ${failedEntries.join(",")})`,
    );
    const out = getResult(runId);
    check(
      out?.marker === "bra74-firstcrash" && out?.looped === true && out?.count === LOOP_ITERATIONS,
      `E RESULT OK: run completed with the loop run to the end (got ${JSON.stringify(out)})`,
    );
    check(queueStatus(runId) === "done", `E QUEUE OK: ${runId} done (got ${queueStatus(runId)})`);
    const crashes = readJournal(runId).filter((e) => e.event === "host-crash");
    check(crashes.length >= 1, `E JOURNAL OK: at least one host-crash event (got ${crashes.length})`);
    check(
      crashes[0]?.slice === "run" && crashes[0]?.signal === "SIGKILL",
      `E JOURNAL OK: host-crash is the first slice ("run"), signal SIGKILL (got ${JSON.stringify(crashes[0])?.slice(0, 200)})`,
    );
    check(markerLines(marker) === 1, `E MARKER OK: exec ran exactly once (got ${markerLines(marker)} line(s))`);
  } finally {
    try {
      driveProc.kill("SIGKILL");
    } catch {
      /* already dead */
    }
  }
}

// ------------------------------------------------------------ F. gap #3 restart survival + fires-once
async function testDurableTimerRestart(): Promise<void> {
  console.log("\n=== F. gap#3: timer survives a host restart, fires exactly once (hostile re-drives) ===");
  const dir = path.join(WORKDIR, "state-f");
  fs.mkdirSync(dir, { recursive: true });
  const runId = "bra74-f";
  const trapId = "bra74-f/trap-0";
  const host1 = new Host({ stateDir: dir, clock: "real" });
  host1.submit(path.join(ROOT, "tests", "workflows", "workflow-bra75-sleep.ts"), {
    runId,
    input: { sleepMs: 2500 },
  });
  const q1 = await host1.runQueue();
  const e1 = q1.find((e) => e.runId === runId);
  check(e1?.status === "held" && !!e1?.timerHold, `F HOLD OK: first drive suspends held with a timerHold (got ${e1?.status})`);
  const wakeAtMs = e1?.timerHold?.wakeAtMs ?? 0;
  check(wakeAtMs > Date.now(), `F WAKEAT OK: wakeAt in the future (${e1?.timerHold?.wakeAt})`);
  check(host1.result(runId).status === "held" && host1.result(runId).wakeAt === e1?.timerHold?.wakeAt,
    `F RESULT OK: result() reports held + wakeAt, not a gate`);
  // Host restart: a NEW Host over the same stateDir, before due.
  const host2 = new Host({ stateDir: dir, clock: "real" });
  check(host2.timerHoldFor(runId)?.wakeAtMs === wakeAtMs, `F RESTART OK: fresh Host reads the persisted wakeAt`);
  const q2 = await host2.runQueue();
  check(q2.find((e) => e.runId === runId)?.status === "held", `F SKIP OK: not-yet-due drive after restart leaves it held`);
  check(
    host2.lastTimerSkips.some((x) => x.runId === runId && x.wakeAt === e1?.timerHold?.wakeAt),
    `F SKIP OK: the skip is named in lastTimerSkips`,
  );
  check(host2.journal(runId).filter((e) => e.event === "timer-fired").length === 0, `F SKIP OK: no early fire`);
  // Due, in yet another Host (the restart that resumes it).
  await sleep(Math.max(0, wakeAtMs - Date.now()) + 100);
  const host3 = new Host({ stateDir: dir, clock: "real" });
  const q3 = await host3.runQueue();
  check(q3.find((e) => e.runId === runId)?.status === "done", `F DUE OK: due drive after restart completes the run`);
  check((host3.result(runId).output as any)?.sleptMs === 2500, `F RESULT OK: sleptMs 2500 (got ${JSON.stringify(host3.result(runId).output)})`);
  check(host3.journal(runId).filter((e) => e.event === "timer-fired" && e.trapId === trapId).length === 1,
    `F FIRED OK: exactly one timer-fired`);
  // HOSTILE fires-once: re-drive repeatedly, fresh Hosts included —
  // a fired timer never fires again and the result never changes.
  await host3.runQueue();
  const host4 = new Host({ stateDir: dir, clock: "real" });
  await host4.runQueue();
  check(host4.journal(runId).filter((e) => e.event === "timer-fired" && e.trapId === trapId).length === 1,
    `F HOSTILE OK: still exactly one timer-fired after hostile re-drives`);
  check(host4.result(runId).status === "done", `F HOSTILE OK: still done after hostile re-drives`);
  // Cron half: an absolute target holds the same way, fires once.
  const cronRun = "bra74-f-cron";
  const at = new Date(Date.now() + 2000).toISOString();
  const host5 = new Host({ stateDir: dir, clock: "real" });
  host5.submit(path.join(ROOT, "tests", "workflows", "workflow-bra67-cron.ts"), { runId: cronRun, input: { at } });
  const qc1 = await host5.runQueue();
  const ec = qc1.find((e) => e.runId === cronRun);
  check(ec?.status === "held" && ec?.timerHold?.type === "cron" && ec?.timerHold?.wakeAt === at,
    `F CRON OK: cron suspends held with wakeAt = target (got ${ec?.status} ${ec?.timerHold?.wakeAt})`);
  await sleep(Math.max(0, Date.parse(at) - Date.now()) + 100);
  const host6 = new Host({ stateDir: dir, clock: "real" });
  const qc2 = await host6.runQueue();
  check(qc2.find((e) => e.runId === cronRun)?.status === "done", `F CRON OK: due drive completes the cron run`);
  check(host6.journal(cronRun).filter((e) => e.event === "timer-fired").length === 1, `F CRON OK: exactly one timer-fired`);
  // Virtual mode unchanged: one drive completes, no timer events.
  const vDir = path.join(WORKDIR, "state-f-virtual");
  fs.mkdirSync(vDir, { recursive: true });
  const vHost = new Host({ stateDir: vDir, clock: "virtual" });
  vHost.submit(path.join(ROOT, "tests", "workflows", "workflow-bra75-sleep.ts"), {
    runId: "bra74-f-virtual",
    input: { sleepMs: 60_000 },
  });
  const qv = await vHost.runQueue();
  check(qv.find((e) => e.runId === "bra74-f-virtual")?.status === "done", `F VIRTUAL OK: virtual sleep completes in one drive`);
  check(
    vHost.journal("bra74-f-virtual").filter((e) => e.event === "timer-held" || e.event === "timer-fired").length === 0,
    `F VIRTUAL OK: no timer events in virtual mode`,
  );
}

async function main(): Promise<number> {
  try {
    await testResumeSliceCrash();
    await testRepairAfterCrash();
    await testSleepDeadline();
    await testAdapterTimeout();
    await testFirstSliceCrash();
    await testDurableTimerRestart();
  } finally {
    if (serverProc) {
      try {
        serverProc.kill("SIGKILL");
      } catch {
        /* already dead */
      }
    }
  }
  console.log(`\n--- evidence ---`);
  console.log(`workdir: ${WORKDIR}`);
  if (FAILURES.length) {
    console.log(`\nFAIL bra74 suite: ${FAILURES.length} failure(s)`);
    return 1;
  }
  console.log(
    "\nPASS bra74 crash-resume suite (resume from last blob after C-host crash, durable timer sleep/cron, adapter timeout aligned with server settle time)",
  );
  return 0;
}

process.exit(await main());
