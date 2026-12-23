#!/usr/bin/env bun
/**
 * Streaming trap output + subscribe (backlog slice 15).
 *
 * `stream: true` on an exec/job trap journals `trap-progress`
 * events LIVE while the trap runs; `agentts subscribe <runId>`
 * tails them as JSONL, replays after terminal, and resumes
 * with `--after <seq>`. Terminal results are byte-identical
 * to the batch path.
 *
 *   A. Live exec: subscriber sees line-one while the driver
 *      is still blocked in the trap; terminal stdout/stderr/
 *      exitCode exact incl. partial tail; seq 1..4; subscribe
 *      ends subscribe-terminal done.
 *   B. Batch twin: same command without stream — identical
 *      terminal result, zero progress events.
 *   C. Replay/resume/query: --after 2 yields seq 3,4 +
 *      terminal; --after 99 terminal only; query progress
 *      count/lastSeq/last.
 *   D. Live job: worker protocol lines (text + JSON data) and
 *      plain stderr stream live; result value exact; stdout
 *      result channel never streamed.
 *   E. Flood caps: 5000-char line truncated named, 512-event
 *      cap, trap-progress-dropped named with the count,
 *      terminal stdout exact and complete.
 *   F. Failing exec: progress journaled, exitCode 3 exact.
 *   G. Hostile subscribe: unknown run, garbage/dup/missing
 *      --after, unknown flag refused named; queued run
 *      --timeout-ms exits 2 naming lastSeq to resume from.
 *   H. Hostile stream args + corrupt journal: stream:"yes"
 *      and gate stream:true fail named, nothing dispatched;
 *      forged/corrupt/partial journal lines named
 *      subscribe-corrupt, never emitted, stream intact.
 *   I. Cross-shift kill: driver SIGKILLed (process group)
 *      mid-stream; progress survives, subscribe replays +
 *      times out named, query sees it; fresh queue run
 *      re-drives to done (counter proves at-least-once),
 *      seq monotonic, resume --after 1 has no dup/loss.
 *   J. Mock adapter: stream:true canned answer, zero
 *      progress, terminal unchanged.
 *
 * Every leg uses fresh CLI processes over a state dir.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-streaming.ts
 *   (run.sh sets DURABLETS_HOST and runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-streaming.ts");
const WORKER = path.join(ROOT, "tests", "fixtures", "streaming-worker.ts");
const WORKDIR = process.env.STREAMING_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "streaming-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const FAILURES: string[] = [];
let checks = 0;
function check(cond: boolean, msg: string): void {
  checks++;
  if (cond) console.log(msg);
  else {
    console.log(`FAIL: ${msg}`);
    FAILURES.push(msg);
  }
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

interface AsyncCli {
  done: Promise<{ rc: number; out: string; err: string }>;
  out: () => string;
  pid: number;
}
function cliAsync(args: string[], detached = false): AsyncCli {
  const p = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
    detached,
  });
  let out = "";
  let err = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (err += d));
  const done = new Promise<{ rc: number; out: string; err: string }>((resolve) => {
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err }));
  });
  return { done, out: () => out, pid: p.pid ?? -1 };
}

function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function submit(sd: string, runId: string, mode: string, extra: string[] = [], input: object = {}) {
  return cli([
    "run", WORKFLOW, "--run-id", runId, "--adapter", "direct",
    "--input", JSON.stringify({ mode, ...input }),
    "--state-dir", sd, ...extra,
  ]);
}
function drive(sd: string, extra: string[] = []) {
  return cli(["queue", "run", "--adapter", "direct", "--state-dir", sd, ...extra]);
}
function resultOf(sd: string, runId: string): any {
  const r = cli(["result", runId, "--state-dir", sd]);
  try {
    return JSON.parse(r.out);
  } catch {
    return { __raw: r.out, __err: r.err, __rc: r.rc };
  }
}
function journal(sd: string, runId: string): any[] {
  const p = path.join(sd, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}
function queueEntry(sd: string, runId: string): any {
  const p = path.join(sd, "queue.json");
  if (!fs.existsSync(p)) return null;
  const q = JSON.parse(fs.readFileSync(p, "utf8"));
  const es = (Array.isArray(q) ? q : q.entries).filter((e: any) => e.runId === runId);
  return es[es.length - 1] ?? null;
}
function progressOf(sd: string, runId: string): any[] {
  return journal(sd, runId).filter(
    (e) => e.event === "trap-progress" || e.event === "trap-progress-dropped",
  );
}
function jsonLines(out: string): any[] {
  return out.split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return true;
    await sleep(50);
  }
  check(false, `timeout waiting for: ${what}`);
  return false;
}

// ---------------------------------------------------------------- A. live exec
const sdA = stateDirFor("a-live");
{
  const sub = submit(sdA, "live1", "exec");
  check(sub.rc === 0, `A OK: streaming exec submitted (${sub.rc} ${sub.err.trim().slice(0, 200)})`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--state-dir", sdA]);
  const subscriber = cliAsync(["subscribe", "live1", "--state-dir", sdA]);
  let driverDone = false;
  void driver.done.then(() => { driverDone = true; });
  const sawLive = await waitFor(
    () => subscriber.out().includes("line-one"),
    30_000,
    "subscriber sees line-one",
  );
  check(sawLive && !driverDone,
    `A OK: progress live — subscriber saw line-one while driver still blocked in the trap (driverDone=${driverDone})`);
  const q = cli(["query", "live1", "--state-dir", sdA]);
  const parsedQ = q.rc === 0 ? JSON.parse(q.out) : {};
  check(parsedQ.progress?.count >= 1 && parsedQ.progress?.lastSeq >= 1,
    `A OK: query sees live progress cross-process mid-trap (${JSON.stringify(parsedQ.progress)})`);
  const [drv, subRes] = await Promise.all([driver.done, subscriber.done]);
  const events = jsonLines(subRes.out);
  const prog = events.filter((e) => e.event === "trap-progress");
  const term = events[events.length - 1];
  check(drv.rc === 0 && subRes.rc === 0 &&
    prog.map((e) => `${e.seq}:${e.stream}:${e.line}`).join("|") ===
      "1:stdout:line-one|2:stderr:err-one|3:stdout:line-two|4:stdout:partial-tail" &&
    term?.event === "subscribe-terminal" && term.status === "done" && term.progressCount === 4,
    `A OK: subscribe stream seq/stream/line exact + terminal done (${subRes.out.trim().slice(0, 400)})`);
  const res = resultOf(sdA, "live1");
  check(res.stdout === "line-one\nline-two\npartial-tail" && res.stderr === "err-one\n" && res.exitCode === 0,
    `A OK: terminal result exact incl. partial tail (${JSON.stringify(res)})`);
}

// ---------------------------------------------------------------- B. batch twin
{
  const sd = stateDirFor("b-batch");
  submit(sd, "batch1", "exec-batch");
  const drv = drive(sd);
  const res = resultOf(sd, "batch1");
  const subRes = cli(["subscribe", "batch1", "--state-dir", sd]);
  const events = jsonLines(subRes.out);
  check(drv.rc === 0 && res.stdout === "line-one\nline-two\npartial-tail" &&
    res.stderr === "err-one\n" && res.exitCode === 0 &&
    progressOf(sd, "batch1").length === 0 &&
    events.length === 1 && events[0].event === "subscribe-terminal" && events[0].progressCount === 0,
    `B OK: batch twin terminal byte-identical, zero progress, subscribe terminal only (${JSON.stringify(res)})`);
}

// ---------------------------------------------------------------- C. replay/resume/query
{
  const resumed = cli(["subscribe", "live1", "--after", "2", "--state-dir", sdA]);
  const events = jsonLines(resumed.out);
  check(resumed.rc === 0 &&
    events.filter((e) => e.event === "trap-progress").map((e) => e.seq).join(",") === "3,4" &&
    events[events.length - 1]?.event === "subscribe-terminal",
    `C OK: resume --after 2 yields seq 3,4 + terminal, no dup/loss (${resumed.out.trim().slice(0, 300)})`);
  const past = cli(["subscribe", "live1", "--after", "99", "--state-dir", sdA]);
  const pastEvents = jsonLines(past.out);
  check(past.rc === 0 && pastEvents.length === 1 && pastEvents[0].lastSeq === 4,
    `C OK: --after past end yields terminal only naming lastSeq (${past.out.trim()})`);
  const q = cli(["query", "live1", "--state-dir", sdA]);
  const parsed = q.rc === 0 ? JSON.parse(q.out) : {};
  check(parsed.progress?.count === 4 && parsed.progress?.lastSeq === 4 &&
    parsed.progress?.dropped === 0 && parsed.progress?.last?.line === "partial-tail",
    `C OK: query progress count/lastSeq/dropped/last (${JSON.stringify(parsed.progress)})`);
}

// ---------------------------------------------------------------- D. live job
{
  const sd = stateDirFor("d-job");
  const workersJson = path.join(sd, "workers.json");
  fs.writeFileSync(workersJson, JSON.stringify({ "stream-echo": WORKER }));
  const sub = submit(sd, "job1", "job", ["--workers-config", workersJson]);
  check(sub.rc === 0, `D OK: streaming job submitted (${sub.rc} ${sub.err.trim().slice(0, 200)})`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--workers-config", workersJson, "--state-dir", sd]);
  const subscriber = cliAsync(["subscribe", "job1", "--state-dir", sd]);
  let driverDone = false;
  void driver.done.then(() => { driverDone = true; });
  const sawLive = await waitFor(
    () => subscriber.out().includes("starting n=7"),
    30_000,
    "subscriber sees job progress",
  );
  check(sawLive && !driverDone,
    `D OK: job progress live while worker still running (driverDone=${driverDone})`);
  const [drv, subRes] = await Promise.all([driver.done, subscriber.done]);
  const prog = jsonLines(subRes.out).filter((e) => e.event === "trap-progress");
  check(drv.rc === 0 && subRes.rc === 0 && prog.length === 4 &&
    prog[0].stream === "progress" && prog[0].line === "starting n=7" &&
    prog[1].stream === "progress" && prog[1].data?.phase === "half" && prog[1].data?.n === 7 &&
    prog[2].stream === "stderr" && prog[2].line === "plain stderr note" &&
    prog[3].stream === "progress" && prog[3].line === "finishing" &&
    !subRes.out.includes("streamed-7"),
    `D OK: protocol text+JSON data+plain stderr streamed, result channel not streamed (${subRes.out.trim().slice(0, 400)})`);
  const res = resultOf(sd, "job1");
  check(res.jobValue === "streamed-7",
    `D OK: terminal job result exact (${JSON.stringify(res)})`);
}

// ---------------------------------------------------------------- E. flood caps
{
  const sd = stateDirFor("e-flood");
  submit(sd, "flood1", "exec-flood");
  const drv = drive(sd);
  const prog = progressOf(sd, "flood1");
  const droppedEv = prog[prog.length - 1];
  const res = resultOf(sd, "flood1");
  const lines = typeof res.stdout === "string" ? res.stdout.split("\n").filter(Boolean) : [];
  check(drv.rc === 0 && prog.length === 513 &&
    prog[0].truncated === true && prog[0].lineChars === 5000 && prog[0].line.length === 4096 &&
    prog[511].line === "flood-511" &&
    droppedEv.event === "trap-progress-dropped" && droppedEv.dropped === 89 &&
    droppedEv.cap === 512 && droppedEv.seq === 513,
    `E OK: line truncated named, 512 cap, dropped=89 named seq 513 (prog=${prog.length} dropped=${JSON.stringify(droppedEv)})`);
  check(lines.length === 601 && lines[0] === "x".repeat(5000) && lines[600] === "flood-600",
    `E OK: terminal stdout exact+complete despite progress caps (lines=${lines.length})`);
  const q = cli(["query", "flood1", "--state-dir", sd]);
  const parsed = q.rc === 0 ? JSON.parse(q.out) : {};
  check(parsed.progress?.count === 512 && parsed.progress?.dropped === 89 && parsed.progress?.lastSeq === 513,
    `E OK: query progress names cap+dropped (${JSON.stringify(parsed.progress?.count)}/${JSON.stringify(parsed.progress?.dropped)})`);
}

// ---------------------------------------------------------------- F. failing exec
{
  const sd = stateDirFor("f-fail");
  submit(sd, "fail1", "exec-fail");
  const drv = drive(sd);
  const res = resultOf(sd, "fail1");
  const prog = progressOf(sd, "fail1");
  check(drv.rc === 0 && res.exitCode === 3 && res.stdout === "before-fail\n" &&
    res.stderr === "fail-err\n" &&
    prog.map((e) => e.line).join(",") === "before-fail,fail-err",
    `F OK: failing exec progress journaled, terminal exitCode/stdout/stderr exact (${JSON.stringify(res)})`);
}

// ---------------------------------------------------------------- G. hostile subscribe
{
  const sd = stateDirFor("g-hostile");
  submit(sd, "queued1", "exec");
  const cases: [string, string[], string][] = [
    ["unknown run", ["subscribe", "ghost", "--state-dir", sd], "no run ghost"],
    ["negative after", ["subscribe", "queued1", "--after", "-1", "--state-dir", sd], "--after"],
    ["fractional after", ["subscribe", "queued1", "--after", "1.5", "--state-dir", sd], "--after"],
    ["dup after", ["subscribe", "queued1", "--after", "1", "--after", "2", "--state-dir", sd], "given 2 times"],
    ["missing after value", ["subscribe", "queued1", "--after", "--state-dir", sd], "--after"],
    ["unknown flag", ["subscribe", "queued1", "--frobnicate", "1", "--state-dir", sd], "unknown flag"],
    ["no runId", ["subscribe", "--state-dir", sd], "needs a runId"],
  ];
  for (const [name, args, needle] of cases) {
    const r = cli(args);
    check(r.rc === 1 && (r.err + r.out).includes(needle),
      `G OK: hostile subscribe ${name} refused named rc1 (${(r.err + r.out).trim().slice(0, 160)})`);
  }
  const timed = cli(["subscribe", "queued1", "--timeout-ms", "300", "--state-dir", sd]);
  const timedEvents = jsonLines(timed.out);
  check(timed.rc === 2 && timedEvents.length === 1 &&
    timedEvents[0].event === "subscribe-timeout" && timedEvents[0].lastSeq === 0 &&
    timedEvents[0].detail.includes("--after 0"),
    `G OK: queued run subscribe timeout exit 2 naming resume cursor (${timed.out.trim()})`);
}

// ---------------------------------------------------------------- H. hostile stream + corrupt journal
{
  const sd = stateDirFor("h-hostile-stream");
  submit(sd, "badstream", "hostile-stream");
  const drv1 = drive(sd);
  const e1 = queueEntry(sd, "badstream");
  check(e1?.status === "failed" &&
    String(e1?.error ?? "").includes("exec stream must be a boolean") &&
    progressOf(sd, "badstream").length === 0,
    `H OK: stream:"yes" fails named, nothing streamed (drive rc=${drv1.rc} status=${e1?.status} ${String(e1?.error ?? "").slice(0, 160)})`);
  submit(sd, "badgate", "hostile-gate-stream");
  drive(sd);
  const e2 = queueEntry(sd, "badgate");
  check(e2?.status === "failed" &&
    String(e2?.error ?? "").includes("only exec and job traps stream"),
    `H OK: gate stream:true refused named at dispatch (${String(e2?.error ?? "").slice(0, 160)})`);

  // Corrupt/forged/partial journal tail on the settled live run.
  const jf = path.join(sdA, "journals", "live1.journal");
  fs.appendFileSync(jf, JSON.stringify({
    event: "trap-progress", runId: "live1", trapId: "forged", ordinal: 0,
    type: "exec", seq: 99, stream: "stdout", line: "FORGED", wallTs: new Date().toISOString(),
  }) + "\n");
  fs.appendFileSync(jf, '{"event":"trap-progress","runId":"live1",broken\n');
  fs.appendFileSync(jf, '{"event":"trap-progress","runId":"live1","seq":5');
  const subRes = cli(["subscribe", "live1", "--state-dir", sdA]);
  const events = jsonLines(subRes.out);
  const prog = events.filter((e) => e.event === "trap-progress");
  const corrupt = events.filter((e) => e.event === "subscribe-corrupt");
  check(subRes.rc === 0 && prog.length === 4 && !subRes.out.includes("FORGED") &&
    corrupt.length >= 2 &&
    events[events.length - 1]?.event === "subscribe-terminal",
    `H OK: forged/corrupt/partial lines named subscribe-corrupt, never emitted, stream intact (corrupt=${corrupt.length})`);
}

// ---------------------------------------------------------------- I. cross-shift kill
{
  const sd = stateDirFor("i-kill");
  const counter = path.join(sd, "counter.txt");
  submit(sd, "kill1", "counter", [], { counterFile: counter });
  const driver = cliAsync(
    ["queue", "run", "--adapter", "direct", "--state-dir", sd],
    true, // detached: own process group, kill driver+runner+command
  );
  const sawTick = await waitFor(
    () => progressOf(sd, "kill1").some((e) => e.line === "tick-one"),
    30_000,
    "tick-one progress journaled",
  );
  check(sawTick, `I OK: progress journaled before kill`);
  try {
    process.kill(-driver.pid, "SIGKILL");
  } catch {
    process.kill(driver.pid, "SIGKILL");
  }
  await driver.done;
  await sleep(300);
  const timed = cli(["subscribe", "kill1", "--timeout-ms", "400", "--state-dir", sd]);
  const timedEvents = jsonLines(timed.out);
  check(timed.rc === 2 &&
    timedEvents.some((e) => e.event === "trap-progress" && e.line === "tick-one" && e.seq === 1) &&
    timedEvents[timedEvents.length - 1]?.event === "subscribe-timeout" &&
    timedEvents[timedEvents.length - 1]?.lastSeq === 1,
    `I OK: after SIGKILL, fresh subscriber replays tick-one + timeout named lastSeq=1 (${timed.out.trim().slice(0, 300)})`);
  const q = cli(["query", "kill1", "--state-dir", sd]);
  const parsedQ = q.rc === 0 ? JSON.parse(q.out) : {};
  check(parsedQ.progress?.count === 1 && parsedQ.progress?.last?.line === "tick-one",
    `I OK: query cross-shift sees surviving progress (${JSON.stringify(parsedQ.progress)})`);
  const drv2 = drive(sd);
  const res = resultOf(sd, "kill1");
  const counterLines = fs.existsSync(counter)
    ? fs.readFileSync(counter, "utf8").split("\n").filter(Boolean)
    : [];
  const prog = progressOf(sd, "kill1");
  check(drv2.rc === 0 && res.stdout === "tick-one\ntick-two\ntick-done\n" && res.exitCode === 0 &&
    counterLines.length === 2,
    `I OK: restart re-drives to done, terminal exact, counter=2 at-least-once named (rc=${drv2.rc} counter=${counterLines.length} res=${JSON.stringify(res)})`);
  check(prog.map((e) => `${e.seq}:${e.line}`).join("|") ===
    "1:tick-one|2:tick-one|3:tick-two|4:tick-done",
    `I OK: seq monotonic across kill+redrive, no renumbering (${prog.map((e) => `${e.seq}:${e.line}`).join("|")})`);
  const resumed = cli(["subscribe", "kill1", "--after", "1", "--state-dir", sd]);
  const resumedProg = jsonLines(resumed.out).filter((e) => e.event === "trap-progress");
  check(resumed.rc === 0 && resumedProg.map((e) => e.seq).join(",") === "2,3,4",
    `I OK: resume --after 1 post-restart yields 2,3,4 no dup/loss (${resumed.out.trim().slice(0, 300)})`);
}

// ---------------------------------------------------------------- J. mock adapter
{
  const sd = stateDirFor("j-mock");
  const sub = cli([
    "run", WORKFLOW, "--run-id", "mock1", "--adapter", "mock",
    "--input", JSON.stringify({ mode: "exec" }), "--state-dir", sd,
  ]);
  const drv = cli(["queue", "run", "--adapter", "mock", "--state-dir", sd]);
  const subRes = cli(["subscribe", "mock1", "--state-dir", sd]);
  const events = jsonLines(subRes.out);
  check(sub.rc === 0 && drv.rc === 0 && progressOf(sd, "mock1").length === 0 &&
    events.length === 1 && events[0].event === "subscribe-terminal" && events[0].status === "done",
    `J OK: mock stream:true canned, zero progress, subscribe terminal done (${subRes.out.trim()})`);
}

console.log(
  FAILURES.length === 0
    ? `PASS streaming (${checks} OK)`
    : `FAIL streaming (${FAILURES.length}/${checks} failed)`,
);
process.exit(FAILURES.length === 0 ? 0 : 1);
