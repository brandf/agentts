#!/usr/bin/env bun
/**
 * Tests for the file-based message queue (workflows/library/message-queue.ts +
 * workflows/library/message-check.ts + workflows/library/message-send.ts +
 * the message-check periodic in each role's loop config + the
 * message-send entry in each role's dispatch table).
 *
 *   A. The inventory check passes (suite-inventory.json agrees with
 *      run.sh's section definitions on slug + tier) + the new
 *      message-queue section is there with the right file, tier,
 *      area, and alwaysRun.
 *   B. `agentts check` passes on message-check.ts + message-send.ts
 *      (the workflows' default entry functions). message-queue.ts is
 *      a data/builder library, not a workflow — the gate refuses
 *      files with no default entry function — so it is covered by
 *      tsc + §C, not by `agentts check`.
 *   C. Pure unit checks: the message format (validateMessage — every
 *      guard), send (atomic write, naming, ordering, validation
 *      refusal, duplicate-id refusal — the sender-wiring decision,
 *      with the first send intact + the original's seat named),
 *      poll (recipient filter, move-on-read, exactly-once,
 *      invalid handling, empty inbox, missing dir creation, dry
 *      run), deliveryStatus, isQueueAvailable, resolveQueueDir
 *      (explicit wins, default is the documented path), the poll
 *      script (scripts/message-queue-poll.ts — direct runs: dry run
 *      moves nothing, unavailable queue returns the fallback note
 *      with rc 0, unknown recipient exits 2) + the send script
 *      (scripts/message-queue-send.ts — direct runs: sent with id
 *      + file, duplicate id exits 2 with error duplicate-id,
 *      unknown sender/recipient exits 2, missing subject exits 2,
 *      bad metadata-json exits 2, unavailable queue returns the
 *      fallback note with rc 0, dry run writes nothing) + the
 *      workflows' pure helpers (pollScript command building,
 *      parsePollSummary, sendScript command building,
 *      parseSendSummary), the configs (all six roles carry the
 *      dispatch entry + the @hourly periodic entry with the right
 *      recipient; all six roles carry the message-send dispatch
 *      entry and NO message-send periodic — the send is on-demand;
 *      validateRoleLoopConfig clean on all six; buildRoleLoopInput
 *      carries the periodic through with its fields), dispatch
 *      (buildRouting message-check case: workflow path, runId
 *      derivation, recipient required, queueDir optional;
 *      message-send case: workflow path, runId derivation,
 *      sender/recipient/subject/body required, id/queueDir
 *      optional, metadata carried when an object).
 *   D. Live runs through the CLI on direct against scratch trees:
 *      D0 the workflow itself, driven through the CLI — the proof
 *      the thin workflow bundles clean for the C host and the
 *      exec-trap poll script runs; D1 the drill — Implementation
 *      sends, Quality polls, the message is received, the delivery
 *      record survives in read/, a second poll returns nothing
 *      (exactly-once); D2 the down-lead hold — a message written
 *      while the recipient is down is picked up on its next poll;
 *      D3 the loop run — a loop run with the message-check
 *      periodic due fires the sub-run and the next run collects the
 *      message in its results; D4 the fallback trigger — a loop run
 *      whose queue is unavailable returns queueAvailable false and
 *      the loop does not die; D5 the send workflow, driven through
 *      the CLI — the proof the thin send workflow bundles clean
 *      and the exec-trap send script runs — then the message-check
 *      workflow picks the sent message up (the end-to-end proof:
 *      send through the entry point, poll through the other lead's
 *      poll); D6 the self-poll notify — the first caller in its
 *      real shape: the send script invoked from the shell (sender
 *      landing, recipient implementation, an explicit id derived
 *      from the runId), then the message-check workflow picks it
 *      up; a re-invoked self-poll re-sending the same notify id
 *      is refused (duplicate-id), never delivered twice.
 *
 * Hermetic: everything runs in MESSAGEQUEUE_WORKDIR (or a mkdtemp)
 * under ~/tmp/home-tmp (never /tmp — the 512 MB tmpfs fills);
 * nothing touches the real queue dir (every poll/send passes an
 * explicit scratch dir); a throwaway worker server runs on a random
 * port and AGENTTS_WORKER_SERVER points at it before any submit.
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-message-queue.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import {
  buildMessage,
  deliveryStatus,
  isQueueAvailable,
  messageFileName,
  pollMessages,
  resolveQueueDir,
  sendMessage,
  validateMessage,
  KNOWN_RECIPIENTS,
  type QueueMessage,
} from "../workflows/library/message-queue";
import { parsePollSummary, pollScript } from "../workflows/library/message-check";
import { parseSendSummary, sendScript } from "../workflows/library/message-send";
import {
  FLEET_OPS_LOOP,
  IMPLEMENTATION_LOOP,
  KNOWLEDGE_LOOP,
  LANDING_LOOP,
  PM_LOOP,
  QUALITY_LOOP,
  buildRoleLoopInput,
  validateRoleLoopConfig,
  type RoleLoopConfig,
} from "../workflows/library/role-loops";
import { buildRouting, type DispatchProjectConfig } from "../workflows/library/dispatch";
import type { LeadLoopInput, LeadLoopProjectConfig } from "../workflows/library/lead-loop";
import type { JsonValue } from "../workflows/library/dispatch";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const COPY_ROOT = path.resolve(ROOT, "..", "..");
const LEAD_LOOP = path.join(ROOT, "workflows", "library", "lead-loop.ts");
const MESSAGE_CHECK = path.join(ROOT, "workflows", "library", "message-check.ts");
const MESSAGE_SEND = path.join(ROOT, "workflows", "library", "message-send.ts");
const HOME_TMP = path.join(os.homedir(), "tmp", "home-tmp");
fs.mkdirSync(HOME_TMP, { recursive: true });
const WORKDIR = process.env.MESSAGEQUEUE_WORKDIR || fs.mkdtempSync(path.join(HOME_TMP, "message-queue-"));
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
const OWNER = "3e85493f-f748-4bcd-bec6-94be9c25b282";
/** An hour boundary whose hour is NOT in the round cron (the round
 * cron's hours are 1,3,7,11,15,17,19,21,23): at 22:00 UTC the
 * @hourly message-check periodic is due and no lead job is — the
 * loop run dispatches exactly the poll, nothing else. */
const POLL_NOW = "2026-11-27T22:00:00Z";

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

function cli(args: string[], stdinText?: string): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
    input: stdinText,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

/** Run the poll script directly (the workflow's engine, outside any
 * host run) and parse its one-line JSON summary. */
function runPollScript(args: string[]): { rc: number; out: string; summary: Record<string, any> | null } {
  const r = spawnSync(BUN, [path.join(ROOT, "scripts", "message-queue-poll.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
  });
  let summary: Record<string, any> | null = null;
  try {
    summary = JSON.parse((r.stdout ?? "").trim()) as Record<string, any>;
  } catch {
    // stays null — the check names the raw stdout.
  }
  return { rc: r.status ?? 1, out: r.stdout ?? "", summary };
}

/** Run the send script directly (the workflow's engine, outside any
 * host run) and parse its one-line JSON summary. */
function runSendScript(args: string[]): { rc: number; out: string; summary: Record<string, any> | null } {
  const r = spawnSync(BUN, [path.join(ROOT, "scripts", "message-queue-send.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
  });
  let summary: Record<string, any> | null = null;
  try {
    summary = JSON.parse((r.stdout ?? "").trim()) as Record<string, any>;
  } catch {
    // stays null — the check names the raw stdout.
  }
  return { rc: r.status ?? 1, out: r.stdout ?? "", summary };
}

/** Drive one message-check/message-send input through the CLI (submit + queue run
 * + result) and return the parsed result JSON, or null on a CLI
 * failure (the failure is already recorded as a check). */
function driveRun(runId: string, input: unknown, workflow: string = MESSAGE_CHECK): Record<string, any> | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cli([
    "run", workflow,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", STATE_DIR,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
  ]);
  check(sub.rc === 0, `SUBMIT OK: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT OK: submit prints RUN ${runId} (got ${JSON.stringify(sub.out.slice(0, 120))})`);
  if (sub.rc !== 0) return null;
  driveQueue();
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

const SERVER_UP_DEADLINE_MS = 120_000;
async function waitForServer(url: string, deadlineMs: number): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error(`message-queue server did not come up within ${deadlineMs}ms`);
    await sleep(50);
  }
}
let server: Subprocess | null = null;
async function startServer(deadlineMs: number = SERVER_UP_DEADLINE_MS): Promise<void> {
  server = spawn([BUN, path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", STATE_DIR, "--port", String(PORT)], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env },
  });
  try {
    await waitForServer(SERVER_URL, deadlineMs);
  } catch (e) {
    // Kill the spawned server before throwing: a leaked orphan adds
    // to the load that starved this attempt (rotation 69 triage).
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

/** Drive one queue pass and return its rc (0 = clean, 1 = some
 * entry failed — the per-run signal is the run's own result, not
 * the exit code). */
function driveQueue(): number {
  const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--clock", "real", "--gates", "hold"]);
  if (drive.rc !== 0 && drive.rc !== 1) {
    fail(`DRIVE: queue run exits ${drive.rc} (expected 0 or 1): ${(drive.out + drive.err).slice(0, 300)}`);
  }
  return drive.rc;
}

/** Drive one lead-loop input through the CLI (submit + queue run
 * + result) and return the parsed report, or null on a CLI failure
 * (the failure is already recorded as a check). */
function driveLoop(runId: string, input: LeadLoopInput): Record<string, any> | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cli([
    "run", LEAD_LOOP,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", STATE_DIR,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
  ]);
  check(sub.rc === 0, `SUBMIT OK: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT OK: submit prints RUN ${runId} (got ${JSON.stringify(sub.out.slice(0, 120))})`);
  if (sub.rc !== 0) return null;
  driveQueue();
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

function testProject(stateDir: string, baseDir: string): LeadLoopProjectConfig {
  return {
    linearProject: "P-BRA-2",
    repo: COPY_ROOT,
    stateDir,
    roster: { implementation: OWNER },
    thresholds: {},
    workDir: path.join(baseDir, "project-work"),
    resumeDir: path.join(baseDir, "project-resume"),
  };
}

/** The Implementation config with the message-check periodic's
 * queueDir overridden to a scratch dir (hermeticity: a live run
 * must never poll the real inbox — a test run that polled the
 * real dir could consume a real message). */
function configWithQueue(queueDir: string, loopId: string): RoleLoopConfig {
  return {
    ...IMPLEMENTATION_LOOP,
    loopId,
    periodic: IMPLEMENTATION_LOOP.periodic.map((p) =>
      p.workflow === "message-check"
        ? { ...p, fields: { ...(p.fields ?? {}), queueDir } }
        : p,
    ),
  };
}

function buildQueueCase(args: {
  name: string;
  loopId: string;
  runId: string;
  queueDir: string;
  maxIterations: number;
  now?: string;
}): { dir: string; input: LeadLoopInput } {
  const dir = path.join(WORKDIR, "cases", args.name);
  fs.rmSync(dir, { recursive: true, force: true });
  const config = configWithQueue(args.queueDir, args.loopId);
  const input = buildRoleLoopInput(config, testProject(STATE_DIR, dir), OWNER, {}, {
    workDir: path.join(dir, "work"),
    stateDir: STATE_DIR,
    serverUrl: SERVER_URL,
    maxIterations: args.maxIterations,
    ...(args.now !== undefined ? { now: args.now } : {}),
    runId: args.runId,
    launchedBy: "test-director",
  });
  input.run.parkSeconds = 0;
  return { dir, input };
}

function validMessage(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    id: "msg-1",
    sender: "implementation",
    recipient: "quality",
    timestamp: "2026-11-27T22:00:00.000Z",
    subject: "test",
    body: "hello",
    ...over,
  };
}

async function main(): Promise<number> {
  // Hostile: forced 1ms bound fails naming the bound and leaves no
  // orphan server behind (the throw path kills the spawned child).
  let hostileMsg = "";
  try { await startServer(1); } catch (e) { hostileMsg = String(e); }
  check(hostileMsg.includes("within 1ms") && server === null, `MARGIN OK: forced 1ms bound fails naming bound, no orphan server (got ${hostileMsg}, server ${server === null ? "null" : "alive"})`);
  await startServer();
  // Cross-shift: the bound is finite/generous and the next attempt
  // after a killed hostile attempt comes up clean on the same port.
  check(Number.isFinite(SERVER_UP_DEADLINE_MS) && SERVER_UP_DEADLINE_MS >= 120_000 && server !== null, `MARGIN OK: server-up bound finite >=120s, server up after hostile attempt (got ${SERVER_UP_DEADLINE_MS}ms)`);
  try {
    // --------------------------------------------- §A inventory check
    console.log("\n=== §A inventory check ===");
    {
      const r = spawnSync(BUN, [path.join(ROOT, "scripts", "suite-inventory.ts"), "check"], {
        encoding: "utf8",
        cwd: ROOT,
        env: { ...process.env },
      });
      check(r.status === 0, `A OK: suite-inventory check exits 0 (got ${r.status}: ${(r.stdout + r.stderr).slice(0, 200)})`);
      check(
        /inventory check passed: \d+ sections, run\.sh agrees/.test(r.stdout ?? ""),
        `A OK: check prints the agreement line (got ${JSON.stringify((r.stdout ?? "").slice(0, 120))})`,
      );
      const inv = readJson(path.join(ROOT, "suite-inventory.json"));
      const section = (inv?.sections as any[] | undefined)?.find((s) => s.slug === "message-queue");
      check(section !== undefined, `A OK: suite-inventory carries the message-queue section`);
      check(section?.file === "tests/test-message-queue.ts", `A OK: message-queue section names tests/test-message-queue.ts (got ${JSON.stringify(section?.file)})`);
      check(section?.tier === 1, `A OK: message-queue section is tier 1 (got ${JSON.stringify(section?.tier)})`);
      check(section?.area === "lead-loop", `A OK: message-queue section area is lead-loop (got ${JSON.stringify(section?.area)})`);
      check(section?.alwaysRun === false, `A OK: message-queue section alwaysRun is false`);
    }

    // --------------------------------------------- §B agentts check
    console.log("\n=== §B agentts check ===");
    {
      const r = cli(["check", MESSAGE_CHECK, "--state-dir", STATE_DIR]);
      check(r.rc === 0, `CHECK OK: agentts check exits 0 on message-check.ts (got ${r.rc}: ${(r.out + r.err).slice(0, 200)})`);
      check(r.out.includes("CHECK OK"), `CHECK OK: check prints CHECK OK (got ${JSON.stringify(r.out.slice(0, 160))})`);
      check(r.out.includes("checkMessages(MessageCheckInput)"), `CHECK OK: entry is checkMessages(MessageCheckInput) (got ${JSON.stringify(r.out.slice(0, 160))})`);
      const s = cli(["check", MESSAGE_SEND, "--state-dir", STATE_DIR]);
      check(s.rc === 0, `CHECK OK: agentts check exits 0 on message-send.ts (got ${s.rc}: ${(s.out + s.err).slice(0, 200)})`);
      check(s.out.includes("CHECK OK"), `CHECK OK: check prints CHECK OK for message-send.ts (got ${JSON.stringify(s.out.slice(0, 160))})`);
      check(s.out.includes("sendQueuedMessage(MessageSendInput)"), `CHECK OK: entry is sendQueuedMessage(MessageSendInput) (got ${JSON.stringify(s.out.slice(0, 160))})`);
    }

    // --------------------------------------------- §C pure unit checks
    console.log("\n=== §C pure unit checks ===");
    {
      // ---- the message format: validateMessage, every guard.
      check(validateMessage(validMessage()).length === 0, `C FORMAT OK: a valid message validates clean`);
      check(validateMessage(validMessage({ version: 2 })).some((e) => e.includes("version")), `C FORMAT OK: version 2 refused`);
      check(validateMessage(validMessage({ id: "" })).some((e) => e.includes("id")), `C FORMAT OK: empty id refused`);
      check(validateMessage(validMessage({ sender: "director" })).some((e) => e.includes("unknown sender")), `C FORMAT OK: unknown sender refused`);
      check(validateMessage(validMessage({ recipient: "director" })).some((e) => e.includes("unknown recipient")), `C FORMAT OK: unknown recipient refused`);
      check(validateMessage(validMessage({ timestamp: "not-a-date" })).some((e) => e.includes("timestamp")), `C FORMAT OK: bad timestamp refused`);
      check(validateMessage(validMessage({ subject: "" })).some((e) => e.includes("subject")), `C FORMAT OK: empty subject refused`);
      check(validateMessage(validMessage({ body: 3 })).some((e) => e.includes("body")), `C FORMAT OK: non-string body refused`);
      check(validateMessage(validMessage({ extra: 1 })).some((e) => e.includes("unknown field")), `C FORMAT OK: unknown top-level field refused`);
      check(validateMessage(validMessage({ metadata: "x" })).some((e) => e.includes("metadata")), `C FORMAT OK: non-object metadata refused`);
      check(validateMessage(validMessage({ metadata: { a: undefined } })).some((e) => e.includes("metadata")), `C FORMAT OK: non-JSON metadata value refused`);
      check(validateMessage([1, 2]).length === 1, `C FORMAT OK: a non-object message refused`);
      check(validateMessage(validMessage({ metadata: { task: "t-1", n: 2 } })).length === 0, `C FORMAT OK: JSON metadata validates clean`);

      // ---- path resolution.
      const scratchQ = path.join(WORKDIR, "q-resolve");
      check(resolveQueueDir(scratchQ) === scratchQ, `C PATH OK: an explicit queue dir wins`);
      check(resolveQueueDir("").endsWith(path.join("goals", "agentts-r2-milestone", "hidden_files", "messages")), `C PATH OK: the default is the goal hidden_files/messages dir (got ${resolveQueueDir("")})`);
      check(isQueueAvailable(scratchQ), `C PATH OK: a fresh scratch dir is available (and created)`);
      check(fs.existsSync(path.join(scratchQ, "read")) && fs.existsSync(path.join(scratchQ, "invalid")), `C PATH OK: availability creates inbox + read/ + invalid/`);
      const fileAsDir = path.join(WORKDIR, "not-a-dir");
      fs.writeFileSync(fileAsDir, "x");
      check(!isQueueAvailable(fileAsDir), `C PATH OK: a queue dir that is a file is unavailable`);

      // ---- send: atomic write, naming, ordering, refusal.
      const q1 = path.join(WORKDIR, "q-send");
      const s1 = sendMessage(q1, { sender: "implementation", recipient: "quality", subject: "s1", body: "one", id: "id-1", timestamp: "2026-11-27T22:00:00.000Z" });
      check(s1.id === "id-1" && s1.file === "20261127T220000000Z-implementation-id-1.json", `C SEND OK: the file name is compact-timestamp + sender + id (got ${s1.file})`);
      const back = readJson(path.join(q1, s1.file));
      check(back !== null && (back as any).subject === "s1" && (back as any).body === "one", `C SEND OK: the written file parses to the sent message`);
      check(fs.existsSync(path.join(q1, "read")) && fs.existsSync(path.join(q1, "invalid")), `C SEND OK: send creates the queue dirs when missing`);
      const s1b = sendMessage(q1, { sender: "implementation", recipient: "quality", subject: "s1b", body: "two", id: "id-2", timestamp: "2026-11-27T22:00:00.000Z" });
      check(s1b.file !== s1.file, `C SEND OK: two sends in the same millisecond get distinct files`);
      let threw = "";
      try {
        sendMessage(q1, { sender: "implementation", recipient: "director", subject: "x", body: "y" });
      } catch (e) {
        threw = (e as Error).message;
      }
      check(threw.includes("unknown recipient"), `C SEND OK: send to an unknown recipient throws (got ${JSON.stringify(threw.slice(0, 120))})`);
      threw = "";
      try {
        sendMessage(q1, { sender: "implementation", recipient: "quality", subject: "", body: "y" });
      } catch (e) {
        threw = (e as Error).message;
      }
      check(threw.includes("subject"), `C SEND OK: send with an empty subject throws`);
      threw = "";
      try {
        sendMessage(fileAsDir, { sender: "implementation", recipient: "quality", subject: "x", body: "y" });
      } catch (e) {
        threw = (e as Error).message;
      }
      check(threw !== "", `C SEND OK: send to an unavailable queue throws (the caller falls back to the platform handoff)`);

      // ---- poll: recipient filter, move-on-read, exactly-once, ordering, invalid, dry run.
      const q2 = path.join(WORKDIR, "q-poll");
      sendMessage(q2, { sender: "implementation", recipient: "quality", subject: "first", body: "1", id: "m-1", timestamp: "2026-11-27T22:00:00.000Z" });
      sendMessage(q2, { sender: "implementation", recipient: "quality", subject: "second", body: "2", id: "m-2", timestamp: "2026-11-27T22:00:01.000Z" });
      sendMessage(q2, { sender: "landing", recipient: "quality", subject: "third", body: "3", id: "m-3", timestamp: "2026-11-27T22:00:02.000Z" });
      sendMessage(q2, { sender: "implementation", recipient: "landing", subject: "not-yours", body: "4", id: "m-4", timestamp: "2026-11-27T22:00:03.000Z" });
      check(deliveryStatus(q2, "m-1") === "inbox", `C POLL OK: a sent message sits in the inbox before polling`);
      const p1 = pollMessages(q2, "quality");
      check(p1.received.length === 3 && p1.received.map((m) => m.id).join(",") === "m-1,m-2,m-3", `C POLL OK: the poll receives the recipient's messages in timestamp order (got ${p1.received.map((m) => m.id).join(",")})`);
      check(p1.leftForOthers === 1, `C POLL OK: the other recipient's message is left in place (got ${p1.leftForOthers})`);
      check(!fs.existsSync(path.join(q2, "20261127T220000000Z-implementation-m-1.json")) && fs.existsSync(path.join(q2, "read", "20261127T220000000Z-implementation-m-1.json")), `C POLL OK: a received message moves to read/ (the delivery record survives)`);
      check(deliveryStatus(q2, "m-1") === "read", `C POLL OK: deliveryStatus is read after polling`);
      const p2 = pollMessages(q2, "quality");
      check(p2.received.length === 0, `C POLL OK: a second poll returns nothing (exactly-once)`);
      const p3 = pollMessages(q2, "landing");
      check(p3.received.length === 1 && p3.received[0].id === "m-4", `C POLL OK: the other recipient picks its message up on its own poll`);
      const pEmpty = pollMessages(path.join(WORKDIR, "q-empty"), "quality");
      check(pEmpty.received.length === 0 && pEmpty.invalid.length === 0, `C POLL OK: an empty inbox polls clean (and the dirs are created)`);

      // Malformed + invalid files: moved to invalid/, reported, never fatal.
      const q3 = path.join(WORKDIR, "q-invalid");
      fs.mkdirSync(q3, { recursive: true });
      fs.writeFileSync(path.join(q3, "20261127T220000000Z-implementation-bad.json"), "{not json");
      fs.writeFileSync(path.join(q3, "20261127T220000000Z-implementation-wrong.json"), JSON.stringify(validMessage({ recipient: "director", id: "bad-1" })));
      sendMessage(q3, { sender: "implementation", recipient: "quality", subject: "good", body: "g", id: "good-1", timestamp: "2026-11-27T22:00:00.000Z" });
      const p4 = pollMessages(q3, "quality");
      check(p4.received.length === 1 && p4.received[0].id === "good-1", `C POLL OK: the good message is received past the bad files`);
      check(p4.invalid.length === 2 && p4.invalid.every((i) => i.reason !== ""), `C POLL OK: both bad files are reported invalid (got ${p4.invalid.length})`);
      check(fs.existsSync(path.join(q3, "invalid", "20261127T220000000Z-implementation-bad.json")) && fs.existsSync(path.join(q3, "invalid", "20261127T220000000Z-implementation-wrong.json")), `C POLL OK: invalid files are preserved in invalid/, never silently dropped`);
      check(deliveryStatus(q3, "no-such-id") === "unknown", `C POLL OK: deliveryStatus is unknown for a missing id`);

      // A leftover temp file is a send that never completed: ignored, never received.
      const q4 = path.join(WORKDIR, "q-temp");
      fs.mkdirSync(q4, { recursive: true });
      fs.writeFileSync(path.join(q4, "20261127T220000000Z-implementation-x.json.tmp-123-abcd"), JSON.stringify(validMessage()));
      const p5 = pollMessages(q4, "quality");
      check(p5.received.length === 0 && p5.skippedTemp === 1, `C POLL OK: a leftover temp file is skipped, never received`);

      // Dry run: reports what WOULD be received, moves nothing.
      const q5 = path.join(WORKDIR, "q-dry");
      sendMessage(q5, { sender: "implementation", recipient: "quality", subject: "dry", body: "d", id: "dry-1", timestamp: "2026-11-27T22:00:00.000Z" });
      const p6 = pollMessages(q5, "quality", { dryRun: true });
      check(p6.received.length === 1 && p6.received[0].id === "dry-1", `C POLL OK: a dry run reports the message`);
      check(fs.existsSync(path.join(q5, "20261127T220000000Z-implementation-dry-1.json")) && !fs.existsSync(path.join(q5, "read", "20261127T220000000Z-implementation-dry-1.json")), `C POLL OK: a dry run moves nothing`);

      // ---- the poll script (the workflow's engine) + the
      // workflow's pure helpers. The workflow itself is never
      // called directly: it runs exec traps, which only exist
      // inside a host run (its live proof is §D D0).
      const q6 = path.join(WORKDIR, "q-script");
      sendMessage(q6, { sender: "implementation", recipient: "quality", subject: "w1", body: "bodies stay in the files", id: "w-1", timestamp: "2026-11-27T22:00:00.000Z" });
      const sc1 = runPollScript(["--recipient", "quality", "--queue-dir", q6]);
      check(sc1.rc === 0 && sc1.summary !== null && sc1.summary.queueAvailable === true && sc1.summary.receivedCount === 1 && sc1.summary.received[0].id === "w-1", `C SCRIPT OK: the poll script receives the message (got ${JSON.stringify(sc1.summary)})`);
      check(!("body" in (sc1.summary?.received?.[0] as Record<string, unknown> ?? {})), `C SCRIPT OK: the summary carries metadata only, never bodies`);
      check(sc1.summary?.received?.[0]?.sender === "implementation" && sc1.summary?.received?.[0]?.subject === "w1", `C SCRIPT OK: the metadata names sender + subject`);
      check(deliveryStatus(q6, "w-1") === "read", `C SCRIPT OK: the script moves the received message to read/`);
      const scDry = runPollScript(["--recipient", "quality", "--queue-dir", q6, "--dry-run"]);
      check(scDry.rc === 0 && scDry.summary !== null && scDry.summary.receivedCount === 0, `C SCRIPT OK: a dry run after delivery receives nothing (the file already moved)`);
      sendMessage(q6, { sender: "implementation", recipient: "quality", subject: "w2", body: "x", id: "w-2", timestamp: "2026-11-27T22:00:01.000Z" });
      const scDry2 = runPollScript(["--recipient", "quality", "--queue-dir", q6, "--dry-run"]);
      check(scDry2.rc === 0 && scDry2.summary !== null && scDry2.summary.receivedCount === 1 && fs.existsSync(path.join(q6, "20261127T220001000Z-implementation-w-2.json")), `C SCRIPT OK: a dry run with a waiting message reports it and moves nothing`);
      const scDown = runPollScript(["--recipient", "quality", "--queue-dir", fileAsDir]);
      check(scDown.rc === 0 && scDown.summary !== null && scDown.summary.queueAvailable === false && scDown.summary.receivedCount === 0 && (scDown.summary.note ?? "").includes("platform handoff"), `C SCRIPT OK: an unavailable queue returns the fallback note with rc 0 (got ${JSON.stringify(scDown.summary)})`);
      const scBad = runPollScript(["--recipient", "director", "--queue-dir", q6]);
      check(scBad.rc === 2 && scBad.summary !== null && scBad.summary.error === "args" && (scBad.summary.message ?? "").includes("unknown recipient"), `C SCRIPT OK: an unknown recipient exits 2 (got rc ${scBad.rc}: ${JSON.stringify(scBad.summary)})`);
      const scNoRecipient = runPollScript(["--queue-dir", q6]);
      check(scNoRecipient.rc === 2 && scNoRecipient.summary !== null && scNoRecipient.summary.error === "args", `C SCRIPT OK: a missing --recipient exits 2`);
      // The workflow's pure helpers: the poll command and the
      // summary parser.
      const cmd = pollScript({ bunPath: "/opt/hatch-image/bin/bun", scriptPath: COPY_ROOT + "/apps/agentts/scripts/message-queue-poll.ts", recipient: "quality", queueDir: q6, dryRun: true });
      check(cmd.includes("message-queue-poll.ts") && cmd.includes("--recipient") && cmd.includes("'quality'") && cmd.includes("--queue-dir") && cmd.includes("--dry-run"), `C WORKFLOW OK: pollScript builds the bun + script + recipient + queue-dir + dry-run command (got ${JSON.stringify(cmd)})`);
      const parsed = parsePollSummary(JSON.stringify({ queueAvailable: true, receivedCount: 1, receivedTotal: 1, received: [{ id: "x", sender: "implementation", subject: "s", timestamp: "2026-11-27T22:00:00.000Z" }], invalid: [], leftForOthers: 0, skippedTemp: 0, note: null }) + "\n");
      check(parsed.queueAvailable && parsed.receivedCount === 1 && parsed.received[0].id === "x", `C WORKFLOW OK: parsePollSummary parses the script's one-line summary`);
      threw = "";
      try {
        parsePollSummary("not json\n");
      } catch (e) {
        threw = (e as Error).message;
      }
      check(threw.includes("not JSON"), `C WORKFLOW OK: parsePollSummary throws on malformed script output`);

      // ---- the configs: all six roles carry the poll.
      const roles: Array<{ config: RoleLoopConfig; role: string }> = [
        { config: PM_LOOP, role: "program-management" },
        { config: IMPLEMENTATION_LOOP, role: "implementation" },
        { config: QUALITY_LOOP, role: "quality" },
        { config: LANDING_LOOP, role: "landing" },
        { config: FLEET_OPS_LOOP, role: "fleet-ops" },
        { config: KNOWLEDGE_LOOP, role: "knowledge" },
      ];
      check(KNOWN_RECIPIENTS.length === 6, `C CONFIG OK: six known recipients`);
      for (const { config, role } of roles) {
        check(
          config.dispatchTable["message-check"]?.workflow === "apps/agentts/workflows/library/message-check.ts" &&
            config.dispatchTable["message-check"]?.parallel === true,
          `C CONFIG OK: ${role} dispatch table carries message-check -> message-check.ts (parallel)`,
        );
        const per = (config.periodic ?? []).filter((p) => p.workflow === "message-check");
        check(
          per.length === 1 && per[0].cron === "@hourly" && (per[0].fields as Record<string, JsonValue> | undefined)?.recipient === role,
          `C CONFIG OK: ${role} periodic carries one message-check entry @hourly for ${role}`,
        );
        check(
          config.dispatchTable["message-send"]?.workflow === "apps/agentts/workflows/library/message-send.ts" &&
            config.dispatchTable["message-send"]?.parallel === true,
          `C CONFIG OK: ${role} dispatch table carries message-send -> message-send.ts (parallel)`,
        );
        check(
          (config.periodic ?? []).filter((p) => p.workflow === "message-send").length === 0,
          `C CONFIG OK: ${role} carries NO message-send periodic entry — the send is on-demand, never scheduled`,
        );
        check(validateRoleLoopConfig(config).length === 0, `C CONFIG OK: validateRoleLoopConfig is clean for ${role}`);
      }
      {
        const implInput = buildRoleLoopInput(IMPLEMENTATION_LOOP, testProject(STATE_DIR, path.join(WORKDIR, "c-base")), OWNER, {}, {
          workDir: path.join(WORKDIR, "c-work"),
          stateDir: STATE_DIR,
          maxIterations: 1,
        });
        const per = (implInput.run.periodic ?? []).filter((p) => p.workflow === "message-check");
        check(per.length === 1 && (per[0].fields as Record<string, JsonValue>)?.recipient === "implementation", `C CONFIG OK: buildRoleLoopInput carries the message-check periodic through with its fields`);
        check((implInput.run.periodic ?? []).length === 4, `C CONFIG OK: the Implementation input has 4 periodic entries (message-check + 3 leadJobs) (got ${(implInput.run.periodic ?? []).length})`);
        check(implInput.run.dispatchTable["message-check"] !== undefined, `C CONFIG OK: the built dispatch table carries message-check`);
        check(implInput.run.dispatchTable["message-send"] !== undefined, `C CONFIG OK: the built dispatch table carries message-send`);
      }

      // ---- dispatch: the message-check case.
      {
        const project: DispatchProjectConfig = { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: "/state", roster: { implementation: OWNER }, thresholds: {} };
        const routed = buildRouting({ taskId: "t-mq", tag: "message-check", bucket: "ready", fields: { recipient: "quality", queueDir: "/q" } }, "D-1", project, "/w", OWNER, "test-director");
        check(routed.workflow === "apps/agentts/workflows/library/message-check.ts", `C ROUTE OK: message-check routes to library/message-check.ts (got ${routed.workflow})`);
        check(((routed.input as any).run as any).runId === "D-1-t-mq", `C ROUTE OK: message-check runId derives from dispatchId-taskId`);
        check(((routed.input as any).run as any).recipient === "quality" && ((routed.input as any).run as any).queueDir === "/q", `C ROUTE OK: message-check input carries recipient + queueDir`);
        const routedNoDir = buildRouting({ taskId: "t-mq2", tag: "message-check", bucket: "ready", fields: { recipient: "quality" } }, "D-1", project, "/w", OWNER);
        check(((routedNoDir.input as any).run as any).queueDir === undefined, `C ROUTE OK: queueDir is optional (absent: the module default)`);
        let threwRoute = "";
        try {
          buildRouting({ taskId: "t-mq3", tag: "message-check", bucket: "ready", fields: {} }, "D-1", project, "/w", OWNER);
        } catch (e) {
          threwRoute = (e as Error).message;
        }
        check(threwRoute.includes("needs-workflow") && threwRoute.includes("recipient"), `C ROUTE OK: a missing recipient refuses with needs-workflow`);
      }

      // ---- send: a duplicate explicit id is REFUSED (the
      // sender-wiring decision, BACKLOG.md line 3258 NOTE 2 —
      // refuse, never overwrite, never generate a fresh id).
      const qDup = path.join(WORKDIR, "q-dup");
      const d1 = sendMessage(qDup, { sender: "implementation", recipient: "quality", subject: "first", body: "one", id: "dup-1", timestamp: "2026-11-27T22:00:00.000Z" });
      check(d1.id === "dup-1", `C DUP OK: the first send with an explicit id lands (got ${d1.id})`);
      check(deliveryStatus(qDup, "dup-1") === "inbox", `C DUP OK: the first send sits in the inbox`);
      threw = "";
      try {
        sendMessage(qDup, { sender: "implementation", recipient: "quality", subject: "second", body: "two", id: "dup-1", timestamp: "2026-11-27T22:00:01.000Z" });
      } catch (e) {
        threw = (e as Error).message;
      }
      check(threw.includes("duplicate id") && threw.includes("dup-1") && threw.includes("inbox"), `C DUP OK: a re-send with the same id is refused, naming the id + the original's seat (got ${JSON.stringify(threw.slice(0, 160))})`);
      const dupBack = readJson(path.join(qDup, d1.file));
      check(dupBack !== null && (dupBack as any).body === "one", `C DUP OK: the refused re-send leaves the first send intact (the file still holds the first body)`);
      check(deliveryStatus(qDup, "dup-1") === "inbox", `C DUP OK: the first send is still in the inbox after the refused re-send`);
      pollMessages(qDup, "quality");
      check(deliveryStatus(qDup, "dup-1") === "read", `C DUP OK: the first send is read after polling`);
      threw = "";
      try {
        sendMessage(qDup, { sender: "implementation", recipient: "quality", subject: "third", body: "three", id: "dup-1", timestamp: "2026-11-27T22:00:02.000Z" });
      } catch (e) {
        threw = (e as Error).message;
      }
      check(threw.includes("duplicate id") && threw.includes("read"), `C DUP OK: the same id after delivery is still refused, naming read (got ${JSON.stringify(threw.slice(0, 160))})`);
      const d2 = sendMessage(qDup, { sender: "implementation", recipient: "quality", subject: "second", body: "two", id: "dup-2", timestamp: "2026-11-27T22:00:01.000Z" });
      check(d2.id === "dup-2" && deliveryStatus(qDup, "dup-2") === "inbox", `C DUP OK: a fresh id with the same content sends fine`);

      // ---- buildMessage: the dry run validates the same message
      // sendMessage would write.
      const bm1 = buildMessage({ sender: "implementation", recipient: "quality", subject: "s", body: "b" });
      const bm2 = buildMessage({ sender: "implementation", recipient: "quality", subject: "s", body: "b" });
      check(bm1.version === 1 && bm1.id !== "" && bm1.id !== bm2.id, `C BUILD OK: a generated id defaults to a fresh uuid per send`);
      check(!Number.isNaN(Date.parse(bm1.timestamp)), `C BUILD OK: a generated timestamp defaults to now (got ${bm1.timestamp})`);
      check(buildMessage({ sender: "implementation", recipient: "quality", subject: "s", body: "b", id: "fixed", timestamp: "2026-11-27T22:00:00.000Z" }).id === "fixed", `C BUILD OK: an explicit id + timestamp ride through`);

      // ---- the send script (the workflow's engine).
      const qS = path.join(WORKDIR, "q-send-script");
      const ss1 = runSendScript(["--sender", "implementation", "--recipient", "quality", "--subject", "s1", "--body", "one", "--id", "s-1", "--timestamp", "2026-11-27T22:00:00.000Z", "--queue-dir", qS]);
      check(ss1.rc === 0 && ss1.summary !== null && ss1.summary.sent === true && ss1.summary.queueAvailable === true && ss1.summary.id === "s-1" && ss1.summary.file === "20261127T220000000Z-implementation-s-1.json", `C SEND-SCRIPT OK: the send script sends with id + file (got ${JSON.stringify(ss1.summary)})`);
      check(!("body" in (ss1.summary ?? {})), `C SEND-SCRIPT OK: the summary never prints the body back`);
      const sBack = readJson(path.join(qS, "20261127T220000000Z-implementation-s-1.json"));
      check(sBack !== null && (sBack as any).subject === "s1" && (sBack as any).body === "one", `C SEND-SCRIPT OK: the written file parses to the sent message`);
      const ssDup = runSendScript(["--sender", "implementation", "--recipient", "quality", "--subject", "s2", "--body", "two", "--id", "s-1", "--timestamp", "2026-11-27T22:00:01.000Z", "--queue-dir", qS]);
      check(ssDup.rc === 2 && ssDup.summary !== null && ssDup.summary.error === "duplicate-id" && (ssDup.summary.message ?? "").includes("s-1") && (ssDup.summary.message ?? "").includes("inbox"), `C SEND-SCRIPT OK: a duplicate id exits 2 with error duplicate-id, naming the id + the original's seat (got rc ${ssDup.rc}: ${JSON.stringify(ssDup.summary)})`);
      const sBack2 = readJson(path.join(qS, "20261127T220000000Z-implementation-s-1.json"));
      check(sBack2 !== null && (sBack2 as any).body === "one", `C SEND-SCRIPT OK: the refused duplicate leaves the first send intact`);
      const ssBadSender = runSendScript(["--sender", "director", "--recipient", "quality", "--subject", "x", "--body", "y", "--queue-dir", qS]);
      check(ssBadSender.rc === 2 && ssBadSender.summary !== null && ssBadSender.summary.error === "args" && (ssBadSender.summary.message ?? "").includes("unknown sender"), `C SEND-SCRIPT OK: an unknown sender exits 2 (got rc ${ssBadSender.rc}: ${JSON.stringify(ssBadSender.summary)})`);
      const ssBadRecipient = runSendScript(["--sender", "implementation", "--recipient", "director", "--subject", "x", "--body", "y", "--queue-dir", qS]);
      check(ssBadRecipient.rc === 2 && ssBadRecipient.summary !== null && ssBadRecipient.summary.error === "args" && (ssBadRecipient.summary.message ?? "").includes("unknown recipient"), `C SEND-SCRIPT OK: an unknown recipient exits 2`);
      const ssNoSubject = runSendScript(["--sender", "implementation", "--recipient", "quality", "--body", "y", "--queue-dir", qS]);
      check(ssNoSubject.rc === 2 && ssNoSubject.summary !== null && ssNoSubject.summary.error === "args", `C SEND-SCRIPT OK: a missing --subject exits 2`);
      const ssBadMeta = runSendScript(["--sender", "implementation", "--recipient", "quality", "--subject", "x", "--body", "y", "--metadata-json", "[1,2]", "--queue-dir", qS]);
      check(ssBadMeta.rc === 2 && ssBadMeta.summary !== null && ssBadMeta.summary.error === "args", `C SEND-SCRIPT OK: a non-object --metadata-json exits 2`);
      const ssBadMetaJson = runSendScript(["--sender", "implementation", "--recipient", "quality", "--subject", "x", "--body", "y", "--metadata-json", "{nope", "--queue-dir", qS]);
      check(ssBadMetaJson.rc === 2 && ssBadMetaJson.summary !== null && ssBadMetaJson.summary.error === "args", `C SEND-SCRIPT OK: malformed --metadata-json exits 2`);
      const ssMeta = runSendScript(["--sender", "implementation", "--recipient", "quality", "--subject", "meta", "--body", "m", "--id", "s-meta", "--timestamp", "2026-11-27T22:00:02.000Z", "--metadata-json", "{\"runId\":\"r-1\"}", "--queue-dir", qS]);
      check(ssMeta.rc === 0 && ssMeta.summary !== null && ssMeta.summary.sent === true, `C SEND-SCRIPT OK: a send with --metadata-json exits 0`);
      const metaBack = readJson(path.join(qS, "20261127T220002000Z-implementation-s-meta.json"));
      check(metaBack !== null && (metaBack as any).metadata?.runId === "r-1", `C SEND-SCRIPT OK: the metadata rides in the file`);
      const ssDown = runSendScript(["--sender", "implementation", "--recipient", "quality", "--subject", "x", "--body", "y", "--queue-dir", fileAsDir]);
      check(ssDown.rc === 0 && ssDown.summary !== null && ssDown.summary.queueAvailable === false && ssDown.summary.sent === false && (ssDown.summary.note ?? "").includes("platform handoff"), `C SEND-SCRIPT OK: an unavailable queue returns the fallback note with rc 0, sent false (got ${JSON.stringify(ssDown.summary)})`);
      const ssDry = runSendScript(["--sender", "implementation", "--recipient", "quality", "--subject", "dry", "--body", "d", "--id", "dry-s-1", "--timestamp", "2026-11-27T22:00:03.000Z", "--queue-dir", qS, "--dry-run"]);
      check(ssDry.rc === 0 && ssDry.summary !== null && ssDry.summary.sent === false && ssDry.summary.queueAvailable === true && ssDry.summary.id === "dry-s-1" && (ssDry.summary.note ?? "").includes("dry run"), `C SEND-SCRIPT OK: a dry run reports the would-be send and writes nothing (got ${JSON.stringify(ssDry.summary)})`);
      check(!fs.existsSync(path.join(qS, "20261127T220003000Z-implementation-dry-s-1.json")), `C SEND-SCRIPT OK: the dry-run file does not exist`);
      check(deliveryStatus(qS, "dry-s-1") === "unknown", `C SEND-SCRIPT OK: deliveryStatus is unknown for the dry-run id`);
      const ssDryDup = runSendScript(["--sender", "implementation", "--recipient", "quality", "--subject", "dry", "--body", "d", "--id", "s-1", "--timestamp", "2026-11-27T22:00:03.000Z", "--queue-dir", qS, "--dry-run"]);
      check(ssDryDup.rc === 2 && ssDryDup.summary !== null && ssDryDup.summary.error === "duplicate-id", `C SEND-SCRIPT OK: a dry run with a duplicate id exits 2 with duplicate-id`);

      // The send workflow's pure helpers: the send command and the
      // summary parser.
      const scmd = sendScript({ bunPath: "/opt/hatch-image/bin/bun", scriptPath: COPY_ROOT + "/apps/agentts/scripts/message-queue-send.ts", sender: "implementation", recipient: "quality", subject: "s", body: "b", metadata: { runId: "r-1" }, id: "m-1", timestamp: "2026-11-27T22:00:00.000Z", queueDir: qS, dryRun: true });
      check(scmd.includes("message-queue-send.ts") && scmd.includes("--sender") && scmd.includes("'implementation'") && scmd.includes("--recipient") && scmd.includes("'quality'") && scmd.includes("--subject") && scmd.includes("--body") && scmd.includes("--id") && scmd.includes("--metadata-json") && scmd.includes("--queue-dir") && scmd.includes("--dry-run"), `C SEND-WORKFLOW OK: sendScript builds the bun + script + sender/recipient/subject/body + id + metadata + queue-dir + dry-run command (got ${JSON.stringify(scmd)})`);
      const sParsed = parseSendSummary(JSON.stringify({ sent: true, queueAvailable: true, id: "x", file: "f.json", note: null }) + "\n");
      check(sParsed.sent && sParsed.queueAvailable && sParsed.id === "x" && sParsed.file === "f.json", `C SEND-WORKFLOW OK: parseSendSummary parses the script's one-line summary`);
      threw = "";
      try {
        parseSendSummary("not json\n");
      } catch (e) {
        threw = (e as Error).message;
      }
      check(threw.includes("not JSON"), `C SEND-WORKFLOW OK: parseSendSummary throws on malformed script output`);
      threw = "";
      try {
        parseSendSummary(JSON.stringify({ queueAvailable: true }) + "\n");
      } catch (e) {
        threw = (e as Error).message;
      }
      check(threw.includes("missing queueAvailable / sent"), `C SEND-WORKFLOW OK: parseSendSummary throws when sent is missing`);

      // ---- dispatch: the message-send case.
      {
        const project: DispatchProjectConfig = { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: "/state", roster: { implementation: OWNER }, thresholds: {} };
        const routedS = buildRouting({ taskId: "t-ms", tag: "message-send", bucket: "ready", fields: { sender: "implementation", recipient: "quality", subject: "s", body: "b", id: "m-1", queueDir: "/q", metadata: { runId: "r-1" } } }, "D-1", project, "/w", OWNER, "test-director");
        check(routedS.workflow === "apps/agentts/workflows/library/message-send.ts", `C ROUTE OK: message-send routes to library/message-send.ts (got ${routedS.workflow})`);
        check(((routedS.input as any).run as any).runId === "D-1-t-ms", `C ROUTE OK: message-send runId derives from dispatchId-taskId`);
        check(((routedS.input as any).run as any).sender === "implementation" && ((routedS.input as any).run as any).recipient === "quality" && ((routedS.input as any).run as any).subject === "s" && ((routedS.input as any).run as any).body === "b", `C ROUTE OK: message-send input carries sender + recipient + subject + body`);
        check(((routedS.input as any).run as any).id === "m-1" && ((routedS.input as any).run as any).queueDir === "/q", `C ROUTE OK: message-send input carries id + queueDir`);
        check(JSON.stringify(((routedS.input as any).run as any).metadata) === JSON.stringify({ runId: "r-1" }), `C ROUTE OK: message-send input carries metadata when an object`);
        const routedSNoDir = buildRouting({ taskId: "t-ms2", tag: "message-send", bucket: "ready", fields: { sender: "implementation", recipient: "quality", subject: "s", body: "b" } }, "D-1", project, "/w", OWNER);
        check(((routedSNoDir.input as any).run as any).queueDir === undefined && ((routedSNoDir.input as any).run as any).metadata === undefined, `C ROUTE OK: queueDir + metadata are optional (absent: the module default)`);
        let threwRouteS = "";
        try {
          buildRouting({ taskId: "t-ms3", tag: "message-send", bucket: "ready", fields: { sender: "implementation", recipient: "quality", body: "b" } }, "D-1", project, "/w", OWNER);
        } catch (e) {
          threwRouteS = (e as Error).message;
        }
        check(threwRouteS.includes("needs-workflow") && threwRouteS.includes("subject"), `C ROUTE OK: a missing subject refuses with needs-workflow`);
      }
    }

    // --------------------------------------------- §D live runs
    console.log("\n=== §D live runs ===");
    {
      // ---- D0: the workflow itself, driven through the CLI — the
      // proof the thin workflow bundles clean for the C host and
      // the exec-trap poll script runs. (The workflow is never
      // called directly: its exec traps exist only inside a host
      // run.)
      const qD0 = path.join(WORKDIR, "q-d0");
      sendMessage(qD0, { sender: "implementation", recipient: "quality", subject: "d0", body: "through the host", id: "d0-1", timestamp: "2026-11-27T22:00:00.000Z" });
      const r0 = driveRun("message-check-d0", {
        project: { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: STATE_DIR, roster: {} },
        run: { recipient: "quality", queueDir: qD0, runId: "message-check-d0" },
        launchedBy: "test-director",
        owner: OWNER,
      });
      if (r0) {
        check(r0.workflow === "message-check" && r0.verdict === "completed", `D0 OK: the workflow run completes through the host (got ${r0.workflow}/${r0.verdict})`);
        check(r0.queueAvailable === true && r0.receivedCount === 1 && r0.received?.[0]?.id === "d0-1", `D0 OK: the workflow receives the message (got ${JSON.stringify(r0.received)})`);
        check(!("body" in (r0.received?.[0] ?? {})), `D0 OK: the result carries metadata only, never bodies`);
        check(r0.cancelChecked === true && r0.cancelled === false, `D0 OK: the cancel check ran and the run was not cancelled`);
      }
      check(deliveryStatus(qD0, "d0-1") === "read", `D0 OK: the message is in read/ after the workflow run`);

      // ---- D1: the drill — Implementation sends, Quality polls
      // (through the poll script, the workflow's engine).
      const qD1 = path.join(WORKDIR, "q-d1");
      sendMessage(qD1, { sender: "implementation", recipient: "quality", subject: "drill one", body: "first", id: "d1-1", timestamp: "2026-11-27T22:00:00.000Z" });
      sendMessage(qD1, { sender: "implementation", recipient: "quality", subject: "drill two", body: "second", id: "d1-2", timestamp: "2026-11-27T22:00:01.000Z" });
      const d1 = runPollScript(["--recipient", "quality", "--queue-dir", qD1]);
      check(d1.rc === 0 && d1.summary !== null && d1.summary.queueAvailable === true && d1.summary.receivedCount === 2, `D1 OK: Quality receives both drill messages (got ${JSON.stringify(d1.summary?.receivedCount)})`);
      check((d1.summary?.received as any[]).map((m: any) => m.id).join(",") === "d1-1,d1-2", `D1 OK: received in timestamp order with sender + subject metadata`);
      check(deliveryStatus(qD1, "d1-1") === "read" && deliveryStatus(qD1, "d1-2") === "read", `D1 OK: the delivery records survive in read/`);
      const d1b = runPollScript(["--recipient", "quality", "--queue-dir", qD1]);
      check(d1b.rc === 0 && d1b.summary !== null && d1b.summary.receivedCount === 0, `D1 OK: a second poll returns nothing (exactly-once)`);

      // ---- D2 + D3: the down-lead hold, then the loop run picks it up.
      const qD3 = path.join(WORKDIR, "q-d3");
      // Quality sends while Implementation is "down" (no poll yet).
      sendMessage(qD3, { sender: "quality", recipient: "implementation", subject: "held for you", body: "the loop was down", id: "d3-1", timestamp: "2026-11-27T22:00:00.000Z" });
      check(deliveryStatus(qD3, "d3-1") === "inbox", `D2 OK: the message waits in the inbox while the recipient is down (no retry, no expiry)`);
      const loopId = "implementation-loop-d3";
      const c1 = buildQueueCase({ name: "d3-dispatch", loopId, runId: "loop-d3-run1", queueDir: qD3, maxIterations: 1, now: POLL_NOW });
      const out1 = driveLoop("loop-d3-run1", c1.input);
      if (out1) {
        check(out1.verdict === "completed", `D3 OK: run 1 verdict completed (got ${out1.verdict})`);
        check(JSON.stringify(out1.leadJobsDue) === JSON.stringify([]), `D3 OK: no lead job is due at 22:00 (the round cron has no 22) (got ${JSON.stringify(out1.leadJobsDue)})`);
        check((out1.submitted as any[]).length === 1 && (out1.submitted as any[])[0]?.jobId === "periodic-message-check", `D3 OK: run 1 dispatches exactly the message-check periodic (got ${JSON.stringify((out1.submitted as any[]).map((s: any) => s.jobId))})`);
        check((out1.collected as any[]).length === 0, `D3 OK: run 1 collected is empty — the sub-run has not run yet (got ${(out1.collected as any[]).length})`);
      }
      const live1 = readJson(path.join(STATE_DIR, "liveness", loopId + ".json"));
      if (live1) {
        check(JSON.stringify(live1.periodicRunsDone) === JSON.stringify(["message-check"]), `D3 OK: liveness periodicRunsDone is [message-check] (got ${JSON.stringify(live1.periodicRunsDone)})`);
        check(live1.jobsClaimed === 1 && live1.jobsCompleted === 0 && live1.jobsPending === 1, `D3 OK: liveness counts are 1/0/1 — the poll claimed, none completed, one pending (got ${live1.jobsClaimed}/${live1.jobsCompleted}/${live1.jobsPending})`);
      } else {
        fail("D3 the liveness file is readable after run 1");
      }
      // Run 2, same loopId: collects the poll's sub-run.
      const c2 = buildQueueCase({ name: "d3-collect", loopId, runId: "loop-d3-run2", queueDir: qD3, maxIterations: 2, now: POLL_NOW });
      const out2 = driveLoop("loop-d3-run2", c2.input);
      if (out2) {
        const got = (out2.collected as any[]).find((c: any) => c.jobId === "periodic-message-check");
        check(got !== undefined && got.kind === "message-check", `D3 OK: run 2 collects the message-check sub-run`);
        check(got?.result?.receivedCount === 1 && got?.result?.received?.[0]?.id === "d3-1", `D3 OK: the collected result carries the held message (got ${JSON.stringify(got?.result?.received)})`);
        check(got?.result?.queueAvailable === true, `D3 OK: the collected result says the queue was available`);
      }
      check(deliveryStatus(qD3, "d3-1") === "read", `D3 OK: the held message is in read/ after the loop run (the down-lead hold ends on the next poll)`);

      // ---- D4: the fallback trigger — the queue is down, the loop does not die.
      const downFile = path.join(WORKDIR, "q-down-file");
      fs.writeFileSync(downFile, "not a directory");
      const loopId4 = "implementation-loop-d4";
      const c3 = buildQueueCase({ name: "d4-dispatch", loopId: loopId4, runId: "loop-d4-run1", queueDir: downFile, maxIterations: 1, now: POLL_NOW });
      const out3 = driveLoop("loop-d4-run1", c3.input);
      if (out3) {
        check(out3.verdict === "completed", `D4 OK: run 1 verdict completed with the queue down (got ${out3.verdict})`);
        check((out3.submitted as any[]).length === 1, `D4 OK: run 1 still dispatches the poll (the poll reports, it does not fail)`);
      }
      const c4 = buildQueueCase({ name: "d4-collect", loopId: loopId4, runId: "loop-d4-run2", queueDir: downFile, maxIterations: 2, now: POLL_NOW });
      const out4 = driveLoop("loop-d4-run2", c4.input);
      if (out4) {
        const got = (out4.collected as any[]).find((c: any) => c.jobId === "periodic-message-check");
        check(got !== undefined, `D4 OK: run 2 collects the poll's sub-run`);
        check(got?.result?.queueAvailable === false && (got?.result?.note ?? "").includes("platform handoff"), `D4 OK: the collected result says the queue is unavailable and names the platform handoff fallback`);
      }

      // ---- D5: the send workflow, driven through the CLI — the
      // proof the thin send workflow bundles clean for the C host
      // and the exec-trap send script runs — then the message-check
      // workflow picks the sent message up (the end-to-end proof:
      // send through the entry point, poll through the other
      // lead's poll).
      const qD5 = path.join(WORKDIR, "q-d5");
      const r5 = driveRun("message-send-d5", {
        project: { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: STATE_DIR, roster: {} },
        run: { sender: "implementation", recipient: "quality", subject: "d5", body: "through the host", id: "d5-1", timestamp: "2026-11-27T22:00:00.000Z", queueDir: qD5, runId: "message-send-d5" },
        launchedBy: "test-director",
        owner: OWNER,
      }, MESSAGE_SEND);
      if (r5) {
        check(r5.workflow === "message-send" && r5.verdict === "completed", `D5 OK: the send workflow run completes through the host (got ${r5.workflow}/${r5.verdict})`);
        check(r5.queueAvailable === true && r5.sent === true && r5.id === "d5-1" && r5.file === "20261127T220000000Z-implementation-d5-1.json", `D5 OK: the send workflow reports sent with id + file (got sent=${r5.sent} id=${r5.id} file=${r5.file})`);
        check(r5.cancelChecked === true && r5.cancelled === false, `D5 OK: the cancel check ran and the run was not cancelled`);
      }
      check(deliveryStatus(qD5, "d5-1") === "inbox", `D5 OK: the sent message sits in the inbox after the send workflow run`);
      const r5p = driveRun("message-check-d5", {
        project: { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: STATE_DIR, roster: {} },
        run: { recipient: "quality", queueDir: qD5, runId: "message-check-d5" },
        launchedBy: "test-director",
        owner: OWNER,
      });
      if (r5p) {
        check(r5p.workflow === "message-check" && r5p.verdict === "completed", `D5 OK: the poll workflow run completes (got ${r5p.workflow}/${r5p.verdict})`);
        check(r5p.queueAvailable === true && r5p.receivedCount === 1 && r5p.received?.[0]?.id === "d5-1", `D5 OK: the poll picks the sent message up (got ${JSON.stringify(r5p.received)})`);
      }
      check(deliveryStatus(qD5, "d5-1") === "read", `D5 OK: the message is in read/ after the poll`);
      // A duplicate send through the workflow is refused.
      const r5d = driveRun("message-send-d5dup", {
        project: { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: STATE_DIR, roster: {} },
        run: { sender: "implementation", recipient: "quality", subject: "d5 again", body: "second", id: "d5-1", timestamp: "2026-11-27T22:00:01.000Z", queueDir: qD5, runId: "message-send-d5dup" },
        launchedBy: "test-director",
        owner: OWNER,
      }, MESSAGE_SEND);
      if (r5d) {
        check(r5d.workflow === "message-send" && r5d.verdict === "failed", `D5 OK: the duplicate send through the workflow refuses (got ${r5d.workflow}/${r5d.verdict})`);
        check((r5d.note ?? "").includes("duplicate id") && (r5d.note ?? "").includes("d5-1") && (r5d.note ?? "").includes("read"), `D5 OK: the refusal names the duplicate id + the original's seat (got ${JSON.stringify(r5d.note)})`);
        check(r5d.sent === false, `D5 OK: the refused send reports sent false`);
      }

      // ---- D6: the self-poll notify — the first caller in its
      // real shape: the send script invoked from the shell, then
      // the message-check workflow picks it up.
      const qD6 = path.join(WORKDIR, "q-d6");
      const n6 = runSendScript(["--sender", "landing", "--recipient", "implementation", "--subject", "order d6 landed", "--body", "Landing detected the d6 landing at 2026-11-27T22:00:00Z (delivery reviewpush2-d6-merge.json, verdict=merged).", "--id", "landing-detected-reviewpush2-d6-merge", "--timestamp", "2026-11-27T22:00:00.000Z", "--metadata-json", "{\"runId\":\"reviewpush2-d6-merge\",\"mergeId\":\"REVIEWPUSH2-D6-MERGE\"}", "--queue-dir", qD6]);
      check(n6.rc === 0 && n6.summary !== null && n6.summary.sent === true && n6.summary.id === "landing-detected-reviewpush2-d6-merge", `D6 OK: the self-poll notify sends from the shell (got ${JSON.stringify(n6.summary)})`);
      check(deliveryStatus(qD6, "landing-detected-reviewpush2-d6-merge") === "inbox", `D6 OK: the notify sits in Implementation's inbox`);
      const r6p = driveRun("message-check-d6", {
        project: { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: STATE_DIR, roster: {} },
        run: { recipient: "implementation", queueDir: qD6, runId: "message-check-d6" },
        launchedBy: "test-director",
        owner: OWNER,
      });
      if (r6p) {
        check(r6p.receivedCount === 1 && r6p.received?.[0]?.id === "landing-detected-reviewpush2-d6-merge" && r6p.received?.[0]?.sender === "landing", `D6 OK: Implementation's poll picks the notify up (got ${JSON.stringify(r6p.received)})`);
      }
      // A re-invoked self-poll re-sending the same notify id is
      // refused — the first send already landed.
      const n6b = runSendScript(["--sender", "landing", "--recipient", "implementation", "--subject", "order d6 landed", "--body", "Landing detected the d6 landing at 2026-11-27T22:00:00Z (delivery reviewpush2-d6-merge.json, verdict=merged).", "--id", "landing-detected-reviewpush2-d6-merge", "--timestamp", "2026-11-27T22:00:01.000Z", "--metadata-json", "{\"runId\":\"reviewpush2-d6-merge\",\"mergeId\":\"REVIEWPUSH2-D6-MERGE\"}", "--queue-dir", qD6]);
      check(n6b.rc === 2 && n6b.summary !== null && n6b.summary.error === "duplicate-id", `D6 OK: the re-invoked self-poll's re-send is refused with duplicate-id (got rc ${n6b.rc}: ${JSON.stringify(n6b.summary)})`);
      const r6b = driveRun("message-check-d6b", {
        project: { linearProject: "P-BRA-2", repo: COPY_ROOT, stateDir: STATE_DIR, roster: {} },
        run: { recipient: "implementation", queueDir: qD6, runId: "message-check-d6b" },
        launchedBy: "test-director",
        owner: OWNER,
      });
      if (r6b) {
        check(r6b.receivedCount === 0, `D6 OK: the second poll receives nothing — the notify was delivered exactly once (got ${r6b.receivedCount})`);
      }
    }
  } finally {
    await stopServer();
  }

  console.log("");
  if (FAILURES.length) {
    console.log(`MESSAGE-QUEUE FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS message-queue file-based message queue suite (format, send, poll, workflow, configs, dispatch, drill, down-lead hold, loop run, fallback trigger, send workflow, self-poll notify)");
  return 0;
}

process.exit(await main());
