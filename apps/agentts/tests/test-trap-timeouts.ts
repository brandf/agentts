#!/usr/bin/env bun
/**
 * Agent heartbeat + timeout taxonomy (next-slices 2026-12-23
 * slice 3): per-trap `timeouts` on job/exec/decide —
 * scheduleToStartMs (queued -> dispatch), startToCloseMs
 * (dispatch -> settle), heartbeatMs (max progress-signal
 * gap). Schedule/start settle as a catchable TrapTimeout
 * throw naming the kind; a heartbeat miss PARKS the run held
 * named (queue heartbeatPark + journal trap-timeout parked +
 * inbox kind heartbeat-timeout), answer discarded, resumable
 * via inbox resume as a fresh attempt — never a silent kill,
 * never a failure.
 *
 *   A. Heartbeat miss parks named: silent stream exec killed
 *      at the bound (not after its 5s sleep), run held not
 *      failed, inbox/query/status/timeline/result name it,
 *      answer-to-park and caps-to-park refused named, inbox
 *      resume + drive completes attempt 2 exactly once.
 *   B. Heartbeat in time does not park: ticks inside the
 *      bound, total runtime over it, completes no park.
 *   C. Start-to-close settles named: sleep 5 killed at
 *      300ms, workflow catches TrapTimeout kind
 *      start-to-close, journal taxonomy event, no late write.
 *   D. Schedule-to-start settles named: heartbeat-parked run
 *      resumed then left queued past its 300ms bound —
 *      dispatch never starts attempt 2, catchable TrapTimeout
 *      kind schedule-to-start journaled settled.
 *   E. Hostile: 0/negative/non-finite/string/unknown-option/
 *      empty/non-object/over-cap/gate-trap/wrapper bounds
 *      refused named TrapTimeoutRefusal, nothing dispatched
 *      (counter untouched), clean exec recovers. Decide under
 *      bounds completes.
 *   F. Synchronous child heartbeat park holds the parent;
 *      inbox lists heartbeat-timeout with the child named;
 *      resume on the parent completes both exactly once.
 *   G. Cross-shift: driver SIGKILLed while a run sits
 *      heartbeat-parked (sibling slow run mid-exec) — fresh
 *      process still lists it parked named, resume + restart
 *      completes park and sibling exactly once.
 *   H. Mock leg: bounded exec/decide complete under mock,
 *      timeouts journaled on trap-dispatch.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-trap-timeouts.ts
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
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-trap-timeouts.ts");
const WORKDIR =
  process.env.TRAP_TIMEOUTS_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "trap-timeouts-"));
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
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function counter(sd: string): string[] {
  const p = path.join(sd, "counter.txt");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
}
function queueEntries(sd: string): any[] {
  const p = path.join(sd, "queue.json");
  if (!fs.existsSync(p)) return [];
  const q = JSON.parse(fs.readFileSync(p, "utf8"));
  return Array.isArray(q) ? q : q.entries;
}
function latestEntry(sd: string, runId: string): any {
  const es = queueEntries(sd).filter((e) => e.runId === runId);
  return es[es.length - 1];
}
function journalEvents(sd: string, runId: string): any[] {
  const p = path.join(sd, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}
function drive(sd: string, adapter = "direct") {
  return cli(["queue", "run", "--adapter", adapter, "--gates", "hold", "--state-dir", sd]);
}
function submit(sd: string, runId: string, mode: string, adapter = "direct") {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", adapter, "--gates", "hold",
    "--input", JSON.stringify({ mode, counterFile: path.join(sd, "counter.txt"), label: runId }),
    "--state-dir", sd]);
}
function resultJson(sd: string, runId: string): any {
  const r = cli(["result", runId, "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return { __rc: r.rc, __raw: r.out, __err: r.err }; }
}
function queryJson(sd: string, runId: string): any {
  const r = cli(["query", runId, "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return null; }
}
function inboxJson(sd: string): { rc: number; items: any[] } {
  const r = cli(["inbox", "--json", "--state-dir", sd]);
  try { return { rc: r.rc, items: JSON.parse(r.out).parked ?? [] }; } catch { return { rc: r.rc, items: [] }; }
}
async function waitFor(fn: () => boolean, ms: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (fn()) return true;
    await sleep(150);
  }
  return fn();
}

async function main(): Promise<void> {
  // ---- A. heartbeat miss parks named, resume completes
  {
    const sd = stateDirFor("park");
    submit(sd, "park1", "heartbeat-park");
    drive(sd);
    const entry = latestEntry(sd, "park1");
    check(entry?.status === "held", `A: heartbeat miss parks held, not failed/done (status ${entry?.status})`);
    const dispatchEv = journalEvents(sd, "park1").find((e) => e.event === "trap-dispatch");
    const parkedEv = journalEvents(sd, "park1").find((e) => e.event === "trap-timeout" && e.action === "parked");
    const attemptMs = Date.parse(parkedEv?.wallTs) - Date.parse(dispatchEv?.wallTs);
    check(attemptMs >= 900 && attemptMs < 4000,
      `A: silent child killed at heartbeat bound, attempt ${attemptMs}ms << 5s sleep`);
    check(entry?.heartbeatPark?.heartbeatMs === 900 && entry.heartbeatPark.gapMs >= 900,
      `A: queue heartbeatPark names bound+gap (${JSON.stringify(entry?.heartbeatPark)})`);
    check(counter(sd).join(",") === "attempt1", `A: attempt 1 ran, late write never landed (${counter(sd)})`);
    const evs = journalEvents(sd, "park1");
    const parked = evs.find((e) => e.event === "trap-timeout" && e.kind === "heartbeat" && e.action === "parked");
    check(!!parked && parked.boundMs === 900, "A: journal trap-timeout kind heartbeat action parked");
    check(!evs.some((e) => e.event === "trap-dispatched"), "A: parked attempt answer discarded (no trap-dispatched)");
    const inbox = inboxJson(sd);
    const item = inbox.items.find((i) => i.runId === "park1");
    check(inbox.rc === 2 && item?.kind === "heartbeat-timeout" && /heartbeat/.test(item.detail),
      `A: inbox lists heartbeat-timeout named (rc ${inbox.rc}, kind ${item?.kind})`);
    const q = queryJson(sd, "park1");
    check(q?.heartbeatPark?.heartbeatMs === 900 && q?.trapTimeouts?.[0]?.kind === "heartbeat",
      "A: query carries heartbeatPark + trapTimeouts taxonomy");
    const st = cli(["status", "park1", "--state-dir", sd]);
    check(/heartbeat timeout/.test(st.out) && /inbox resume/.test(st.out),
      "A: status plain words name heartbeat park + resume verb");
    const tl = cli(["timeline", "park1", "--state-dir", sd]);
    check(/heartbeat timeout/.test(tl.out) && /parked held/.test(tl.out),
      "A: timeline plain words name heartbeat park");
    const res = resultJson(sd, "park1");
    check(res.__rc === 2 && /HEARTBEAT PARKED/.test(res.__raw ?? "") && /inbox resume/.test(res.__raw ?? ""),
      "A: result held named HEARTBEAT PARKED with resume verb, not failed/budget");
    const badAnswer = cli(["inbox", "resume", "park1", '{"answer":"yes"}', "--state-dir", sd]);
    check(badAnswer.rc !== 0 && /heartbeat-timeout/.test(badAnswer.out + badAnswer.err),
      "A: answer to heartbeat park refused named");
    const badCaps = cli(["inbox", "resume", "park1", "--max-tokens", "10", "--state-dir", sd]);
    check(badCaps.rc !== 0 && /not cost-budget/.test(badCaps.out + badCaps.err),
      "A: caps to heartbeat park refused named");
    check(latestEntry(sd, "park1")?.status === "held", "A: refusals changed nothing (still held)");
    const resumed = cli(["inbox", "resume", "park1", "--state-dir", sd]);
    check(resumed.rc === 0 && latestEntry(sd, "park1")?.status === "queued" &&
      !latestEntry(sd, "park1")?.heartbeatPark,
      "A: inbox resume re-queues, park record cleared");
    drive(sd);
    const done = resultJson(sd, "park1");
    check(latestEntry(sd, "park1")?.status === "done" && done.value === "finished",
      `A: resumed attempt completes (${JSON.stringify(done)})`);
    check(counter(sd).join(",") === "attempt1,attempt2,done",
      `A: exactly one attempt2 + done (${counter(sd)})`);
    check(journalEvents(sd, "park1").some((e) => e.event === "trap-timeout-resumed"),
      "A: journal trap-timeout-resumed");
    check(inboxJson(sd).items.length === 0, "A: inbox empty after completion");
  }

  // ---- B. heartbeat in time does not park
  {
    const sd = stateDirFor("ok");
    submit(sd, "ok1", "heartbeat-ok");
    drive(sd);
    const done = resultJson(sd, "ok1");
    check(latestEntry(sd, "ok1")?.status === "done" && done.value === "ok",
      `B: ticking trap completes (${JSON.stringify(done)})`);
    check(!journalEvents(sd, "ok1").some((e) => e.event === "trap-timeout"),
      "B: no trap-timeout event — heartbeat in time does not park");
    check(counter(sd).join(",") === "ok1", "B: work landed exactly once");
  }

  // ---- C. start-to-close settles named
  {
    const sd = stateDirFor("startclose");
    submit(sd, "sc1", "start-to-close");
    drive(sd);
    const done = resultJson(sd, "sc1");
    check(latestEntry(sd, "sc1")?.status === "done" && /TrapTimeout/.test(done.caught ?? "") &&
      /start-to-close/.test(done.caught ?? ""),
      `C: workflow catches TrapTimeout start-to-close (${done.caught})`);
    const dispatched = journalEvents(sd, "sc1").find((e) => e.event === "trap-dispatched");
    check(typeof dispatched?.wallMs === "number" && dispatched.wallMs < 4000,
      `C: child killed at start-to-close bound, attempt wallMs ${dispatched?.wallMs} << 5s sleep`);
    check(counter(sd).length === 0, "C: late write never landed");
    const ev = journalEvents(sd, "sc1").find((e) => e.event === "trap-timeout");
    check(ev?.kind === "start-to-close" && ev?.action === "settled" && ev?.boundMs === 300,
      "C: journal trap-timeout kind start-to-close action settled");
    const q = queryJson(sd, "sc1");
    check(q?.trapTimeouts?.[0]?.kind === "start-to-close", "C: query trapTimeouts names start-to-close");
    const tl = cli(["timeline", "sc1", "--state-dir", sd]);
    check(/start-to-close timeout/.test(tl.out), "C: timeline plain words name start-to-close");
  }

  // ---- D. schedule-to-start settles named after resume delay
  {
    const sd = stateDirFor("schedule");
    submit(sd, "sched1", "schedule-park");
    drive(sd);
    check(latestEntry(sd, "sched1")?.status === "held", "D: parked first (heartbeat miss)");
    cli(["inbox", "resume", "sched1", "--state-dir", sd]);
    await sleep(800); // queued past the 300ms schedule-to-start bound
    drive(sd);
    const done = resultJson(sd, "sched1");
    check(latestEntry(sd, "sched1")?.status === "done" && /TrapTimeout/.test(done.caught ?? "") &&
      /schedule-to-start/.test(done.caught ?? ""),
      `D: workflow catches TrapTimeout schedule-to-start (${done.caught})`);
    check(counter(sd).join(",") === "attempt1",
      `D: attempt 2 never started (${counter(sd)})`);
    const evs = journalEvents(sd, "sched1").filter((e) => e.event === "trap-timeout");
    check(evs.some((e) => e.kind === "schedule-to-start" && e.action === "settled" && e.boundMs === 300),
      "D: journal trap-timeout kind schedule-to-start action settled");
    check(journalEvents(sd, "sched1").filter((e) => e.event === "trap-dispatch").length === 1,
      "D: no second trap-dispatch — work never started");
  }

  // ---- E. hostile bounds refused named, nothing dispatched
  {
    const sd = stateDirFor("hostile");
    submit(sd, "hostile1", "hostile");
    drive(sd);
    const done = resultJson(sd, "hostile1");
    const caught: string = done.caught ?? "";
    check(latestEntry(sd, "hostile1")?.status === "done" && done.value === "hostile1",
      "E: clean exec recovers after refusals");
    for (const label of ["zero", "negative", "nonfinite", "string", "unknown-option", "empty", "non-object", "over-cap", "gate", "wrapper"]) {
      check(new RegExp(`${label}:[^|]*TrapTimeoutRefusal`).test(caught),
        `E: ${label} refused named TrapTimeoutRefusal`);
    }
    check(!caught.includes("NOT-REFUSED"), "E: no hostile bound slipped through");
    check(counter(sd).join(",") === "hostile1",
      `E: nothing dispatched for refused bounds (counter ${counter(sd)})`);
    const refused = journalEvents(sd, "hostile1").filter((e) => e.event === "trap-timeout-refused");
    check(refused.length >= 8, `E: journal trap-timeout-refused per direct-trap refusal (${refused.length})`);
    submit(sd, "decide1", "decide");
    drive(sd);
    const dec = resultJson(sd, "decide1");
    check(latestEntry(sd, "decide1")?.status === "done" && typeof dec.value === "string",
      "E: decide under bounds completes");
  }

  // ---- F. synchronous child park holds parent
  {
    const sd = stateDirFor("child");
    submit(sd, "parent1", "child");
    drive(sd);
    check(latestEntry(sd, "parent1")?.status === "held",
      "F: child heartbeat park holds parent held, not failed");
    const item = inboxJson(sd).items.find((i) => i.runId === "parent1");
    check(item?.kind === "heartbeat-timeout" && !!item.childRunId,
      `F: inbox heartbeat-timeout names child (${item?.childRunId})`);
    cli(["inbox", "resume", "parent1", "--state-dir", sd]);
    drive(sd);
    const done = resultJson(sd, "parent1");
    check(latestEntry(sd, "parent1")?.status === "done" && done.value === "child-finished",
      `F: resume on parent completes child (${JSON.stringify(done)})`);
    check(counter(sd).join(",") === "child-attempt1,child-attempt2,child-done",
      `F: child exactly once per attempt (${counter(sd)})`);
  }

  // ---- G. cross-shift SIGKILL while parked
  {
    const sd = stateDirFor("kill");
    submit(sd, "parked1", "heartbeat-park");
    drive(sd);
    check(latestEntry(sd, "parked1")?.status === "held", "G: parked before kill");
    submit(sd, "slow1", "slow");
    const driver = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), "queue", "run",
      "--adapter", "direct", "--gates", "hold", "--state-dir", sd],
      { env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
        detached: true, stdio: "ignore" });
    const started = await waitFor(() => counter(sd).includes("slow-start"), 60000);
    check(started, "G: sibling slow run mid-exec under live driver");
    try { process.kill(-(driver.pid ?? -1), "SIGKILL"); } catch { /* already gone */ }
    await sleep(300);
    const item = inboxJson(sd).items.find((i) => i.runId === "parked1");
    check(item?.kind === "heartbeat-timeout" && latestEntry(sd, "parked1")?.status === "held",
      "G: fresh process still lists run parked named after driver SIGKILL");
    cli(["inbox", "resume", "parked1", "--state-dir", sd]);
    drive(sd);
    const parked = resultJson(sd, "parked1");
    const slow = resultJson(sd, "slow1");
    check(latestEntry(sd, "parked1")?.status === "done" && parked.value === "finished",
      "G: resume after kill completes parked run");
    check(latestEntry(sd, "slow1")?.status === "done" && slow.value === "slow1",
      "G: sibling completes after restart");
    const lines = counter(sd);
    check(lines.filter((l) => l === "attempt2").length === 1 &&
      lines.filter((l) => l === "done").length === 1 &&
      lines.filter((l) => l === "slow-done").length === 1 &&
      !lines.includes("late"),
      `G: exactly-once completions, no late writes (${lines})`);
  }

  // ---- H. mock leg
  {
    const sd = stateDirFor("mock");
    submit(sd, "mock1", "mock", "mock");
    drive(sd, "mock");
    const done = resultJson(sd, "mock1");
    check(latestEntry(sd, "mock1")?.status === "done" && /hi:/.test(done.value ?? ""),
      `H: mock bounded exec/decide complete (${JSON.stringify(done)})`);
    check(journalEvents(sd, "mock1").some((e) => e.event === "trap-dispatch" && e.timeouts),
      "H: timeouts journaled on trap-dispatch under mock");
    check(!journalEvents(sd, "mock1").some((e) => e.event === "trap-timeout"),
      "H: no timeout fired under mock");
  }

  console.log(`\n${checks - FAILURES.length}/${checks} checks passed`);
  if (FAILURES.length) {
    console.log(`FAILURES:\n${FAILURES.map((f) => `  - ${f}`).join("\n")}`);
    process.exit(1);
  }
  console.log("PASS trap-timeouts");
}

await main();
