#!/usr/bin/env bun
/**
 * Durable timers + schedules (backlog slice 14).
 *
 * `agentts schedule add <name> --run <wf> (--at|--in|--every)`:
 * a persisted deadline starts the workflow exactly once on
 * the first check at/after it, cross-shift, no daemon.
 * In-workflow sleep/cron timers wake exactly once after the
 * driver is killed mid-wait.
 *
 *   A. One-shot timer cross-shift: added in one process,
 *      deadline passes with no process running, queue run
 *      in a third process fires + drives it in the same
 *      pass; not-due check starts nothing; completed timer
 *      never fires again and refuses re-enable named;
 *      placeholders + provenance on query.
 *   B. Recurring missed slots: coverage rewound 3 hourly
 *      slots (downtime), one check fires them oldest-first
 *      missed=true (last slot on time), next check not-due,
 *      queue run drives each exactly once.
 *   C. Hostile creation refused named, nothing written:
 *      bad/duplicate name, missing workflow, no/two timings,
 *      garbage --every/--in/--at, past/far --at, unknown
 *      placeholder, duplicated flag, missing flag value,
 *      bad input JSON, unknown subcommand/check/remove.
 *   D. Disable/enable/remove, failure isolation, collision,
 *      corrupt store, concurrent checks: disabled timer
 *      accounts nothing, re-enable fires it missed; a
 *      firing the workflow refuses fails named without
 *      advancing and without blocking another schedule; a
 *      pre-created triggered-runId collision fails named,
 *      state put; corrupt store named, queue drive still
 *      works, list/add refuse without overwriting;
 *      concurrent checks start one run.
 *   E. Sleep wake after kill: driver SIGKILLed mid-sleep,
 *      deadline passes while dead, query shows the pending
 *      timer overdue, restart queue run wakes it exactly
 *      once (exec after once, timer-fired journal once,
 *      timer-fired automation once); second drive nothing.
 *   F. Cron wake after kill: same for an absolute cron
 *      target. Hostile timer args (negative/huge sleep,
 *      garbage cron) refuse named TimerRefusal, after-exec
 *      never runs.
 *
 * Every leg uses fresh CLI processes over a state dir, so
 * cross-shift is by construction.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-schedules.ts
 *   (run.sh sets DURABLETS_HOST and runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

const WORKDIR = process.env.SCHEDULES_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "schedules-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-automation.ts");
const TIMER_WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-schedule-timer.ts");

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
function cliAsync(args: string[]): Promise<{ rc: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
      env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err }));
  });
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function queueEntries(stateDir: string): any[] {
  const p = path.join(stateDir, "queue.json");
  if (!fs.existsSync(p)) return [];
  const q = JSON.parse(fs.readFileSync(p, "utf8"));
  return Array.isArray(q) ? q : q.entries;
}
function latestEntry(stateDir: string, runId: string): any {
  const es = queueEntries(stateDir).filter((e) => e.runId === runId);
  return es[es.length - 1];
}
function log(stateDir: string): string[] {
  const p = path.join(stateDir, "counter.txt.log");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").trim().split("\n").filter(Boolean) : [];
}
function journal(stateDir: string, runId: string): any[] {
  const p = path.join(stateDir, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}
function inputFor(stateDir: string, label: string, note = "{{kind}} {{schedule}} seq={{seq}} for={{scheduledFor}} missed={{missed}}"): string {
  return JSON.stringify({
    counterFile: path.join(stateDir, "counter.txt"),
    mode: "exec",
    label,
    note,
  });
}
function addSchedule(stateDir: string, name: string, timing: string[], extra: string[] = [], label = `${name}-run`) {
  return cli([
    "schedule", "add", name, "--run", WORKFLOW, ...timing,
    "--input", inputFor(stateDir, label),
    "--adapter", "direct", "--state-dir", stateDir, ...extra,
  ]);
}
function listSchedules(stateDir: string): any[] {
  const r = cli(["schedule", "list", "--json", "--state-dir", stateDir]);
  return r.rc === 0 ? JSON.parse(r.out) : [];
}
function drive(stateDir: string, extra: string[] = []) {
  return cli(["queue", "run", "--adapter", "direct", "--state-dir", stateDir, ...extra]);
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

// ---------------------------------------------------------------- A. one-shot cross-shift
{
  const sd = stateDirFor("a-once");
  // Wide not-due window: a 1s deadline expires before the early
  // check even spawns under load (daily tier-1 2026-12-23c: the
  // check fired the timer instead of reporting not-due). The
  // deadline is then rewound into the past in the persisted
  // store (the §B downtime simulation), so the due leg needs
  // no wall-clock wait either.
  const add = addSchedule(sd, "wake", ["--in", "1h"], ["--owner", "lead-x"]);
  check(add.rc === 0 && add.out.includes("next firing") && queueEntries(sd).length === 0,
    `A OK: one-shot timer added, deadline persisted, nothing started (${add.rc} ${add.err.trim()})`);
  const early = cli(["schedule", "check", "--state-dir", sd]);
  check(early.rc === 0 && early.out.includes("not due") && queueEntries(sd).length === 0,
    `A OK: not-due check starts nothing (${early.out.trim()})`);
  // Deadline passes with no process running (cross-shift):
  // rewind the persisted nextFireAt into the past.
  const storePath = path.join(sd, "schedules.json");
  const store = JSON.parse(fs.readFileSync(storePath, "utf8"));
  store.schedules[0].nextFireAt = new Date(Date.now() - 60_000).toISOString();
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
  const q = drive(sd);
  const entries = queueEntries(sd);
  check(q.rc === 0 && entries.length === 1 && entries[0].status === "done" &&
    log(sd).join(",") === "wake-run",
    `A OK: queue run fired the due timer and drove it same pass, once (${q.out.trim()} log=${log(sd)})`);
  const entry = entries[0];
  check(entry?.schedule?.schedule === "wake" && entry.schedule.kind === "once" &&
    entry.schedule.seq === 1 && entry.schedule.missed === true &&
    entry.launchedBy === "schedule:wake" && entry.owner === "lead-x",
    `A OK: provenance + launchedBy + owner on queue entry (${JSON.stringify(entry?.schedule)})`);
  const query = cli(["query", entry.runId, "--state-dir", sd]);
  const parsed = query.rc === 0 ? JSON.parse(query.out) : {};
  check(parsed.schedule?.schedule === "wake" && parsed.pendingTimer === null,
    `A OK: query carries schedule provenance, no pending timer (${query.out.trim().slice(0, 200)})`);
  const result = cli(["result", entry.runId, "--state-dir", sd]);
  check(result.out.includes("once wake seq=1") && result.out.includes("missed=true"),
    `A OK: placeholders substituted in triggered input (${result.out.trim().slice(0, 300)})`);
  const stored = listSchedules(sd)[0];
  check(stored?.completedAt && stored.enabled === false && stored.fireCount === 1 &&
    stored.lastTriggeredRunId === entry.runId,
    `A OK: one-shot completed in store (${JSON.stringify(stored?.completedAt)} fires=${stored?.fireCount})`);
  const again = cli(["schedule", "check", "--state-dir", sd]);
  const q2 = drive(sd);
  check(again.out.includes("already fired") && q2.rc === 0 &&
    queueEntries(sd).length === 1 && log(sd).length === 1,
    `A OK: completed timer never fires again (${again.out.trim()})`);
  const reenable = cli(["schedule", "enable", "wake", "--state-dir", sd]);
  check(reenable.rc === 1 && (reenable.err + reenable.out).includes("completed one-shot"),
    `A OK: re-enabling a completed timer refused named (${reenable.err.trim()})`);
}

// ---------------------------------------------------------------- B. recurring missed slots
{
  const sd = stateDirFor("b-every");
  const add = addSchedule(sd, "hourly", ["--every", "1h"]);
  check(add.rc === 0 && add.out.includes("every 3600000ms"),
    `B OK: recurring schedule added (${add.out.trim()})`);
  // Simulate downtime: rewind the persisted nextFireAt three
  // hourly slots into the past (the cross-shift record).
  const storePath = path.join(sd, "schedules.json");
  const store = JSON.parse(fs.readFileSync(storePath, "utf8"));
  const hourStart = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const firstDue = hourStart - 2 * 3_600_000;
  store.schedules[0].nextFireAt = new Date(firstDue).toISOString();
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
  const expected = Math.floor((Date.now() - firstDue) / 3_600_000) + 1;
  const chk = cli(["schedule", "check", "--json", "--state-dir", sd]);
  const outcomes = chk.rc === 0 ? JSON.parse(chk.out) : [];
  const fired = outcomes.filter((o: any) => o.kind === "fired");
  check(fired.length === expected &&
    fired.slice(0, -1).every((o: any) => o.missed === true) &&
    fired[fired.length - 1].missed === false &&
    fired.every((o: any, i: number) =>
      Date.parse(o.scheduledFor) === firstDue + i * 3_600_000),
    `B OK: ${expected} due slots fired oldest-first, missed named (${chk.out.trim().slice(0, 300)})`);
  const quiet = cli(["schedule", "check", "--state-dir", sd]);
  check(quiet.out.includes("not due") && queueEntries(sd).length === expected,
    `B OK: next check not-due, nothing started twice (${quiet.out.trim()})`);
  const q = drive(sd);
  const entries = queueEntries(sd);
  check(q.rc === 0 && entries.every((e) => e.status === "done") &&
    log(sd).length === expected &&
    entries.every((e, i) => e.schedule?.seq === i + 1 && e.schedule.kind === "every"),
    `B OK: every slot drove exactly once with sequenced provenance (log=${log(sd)})`);
  const stored = listSchedules(sd)[0];
  check(stored.fireCount === expected && Date.parse(stored.nextFireAt) > Date.now(),
    `B OK: store advanced past due slots to a future slot (next=${stored.nextFireAt})`);
}

// ---------------------------------------------------------------- C. hostile creation
{
  const sd = stateDirFor("c-hostile");
  const good = addSchedule(sd, "good", ["--in", "1h"]);
  check(good.rc === 0, `C OK: baseline schedule added`);
  const cases: [string, string[]][] = [
    ["bad name", ["schedule", "add", "9bad", "--run", WORKFLOW, "--in", "1h", "--state-dir", sd]],
    ["duplicate name", ["schedule", "add", "good", "--run", WORKFLOW, "--in", "1h", "--state-dir", sd]],
    ["missing workflow", ["schedule", "add", "x1", "--run", path.join(sd, "nope.ts"), "--in", "1h", "--state-dir", sd]],
    ["no timing", ["schedule", "add", "x2", "--run", WORKFLOW, "--state-dir", sd]],
    ["two timings", ["schedule", "add", "x3", "--run", WORKFLOW, "--in", "1h", "--every", "1h", "--state-dir", sd]],
    ["garbage every", ["schedule", "add", "x4", "--run", WORKFLOW, "--every", "hourly", "--state-dir", sd]],
    ["zero every", ["schedule", "add", "x5", "--run", WORKFLOW, "--every", "0s", "--state-dir", sd]],
    ["garbage in", ["schedule", "add", "x6", "--run", WORKFLOW, "--in", "soon", "--state-dir", sd]],
    ["garbage at", ["schedule", "add", "x7", "--run", WORKFLOW, "--at", "tomorrow", "--state-dir", sd]],
    ["past at", ["schedule", "add", "x8", "--run", WORKFLOW, "--at", "2020-01-01T00:00:00Z", "--state-dir", sd]],
    ["far at", ["schedule", "add", "x9", "--run", WORKFLOW, "--at", "2099-01-01T00:00:00Z", "--state-dir", sd]],
    ["unknown placeholder", ["schedule", "add", "x10", "--run", WORKFLOW, "--in", "1h", "--input", JSON.stringify({ counterFile: "x", mode: "exec", label: "{{schedul}}" }), "--state-dir", sd]],
    ["duplicated flag", ["schedule", "add", "x11", "--run", WORKFLOW, "--in", "1h", "--in", "2h", "--state-dir", sd]],
    ["missing flag value", ["schedule", "add", "x12", "--run", WORKFLOW, "--in", "--state-dir", sd]],
    ["bad input JSON", ["schedule", "add", "x13", "--run", WORKFLOW, "--in", "1h", "--input", "{nope", "--state-dir", sd]],
    ["unknown subcommand", ["schedule", "frobnicate", "--state-dir", sd]],
    ["check unknown", ["schedule", "check", "ghost", "--state-dir", sd]],
    ["remove unknown", ["schedule", "remove", "ghost", "--state-dir", sd]],
    ["enable unknown", ["schedule", "enable", "ghost", "--state-dir", sd]],
  ];
  for (const [label, args] of cases) {
    const r = cli(args);
    check(r.rc === 1 && /refused/.test(r.err + r.out),
      `C OK: hostile ${label} refused named (${(r.err || r.out).trim().slice(0, 160)})`);
  }
  check(listSchedules(sd).length === 1 && queueEntries(sd).length === 0,
    `C OK: nothing written/started by hostile creation (schedules=${listSchedules(sd).length})`);
}

// ---------------------------------------------------------------- D. disable/isolation/collision/corrupt/concurrent
{
  const sd = stateDirFor("d-disable");
  addSchedule(sd, "nap", ["--in", "1s"]);
  const dis = cli(["schedule", "disable", "nap", "--state-dir", sd]);
  await sleep(1400);
  const chk = cli(["schedule", "check", "--state-dir", sd]);
  check(dis.rc === 0 && chk.out.includes("disabled") && queueEntries(sd).length === 0,
    `D OK: disabled timer accounts nothing past its deadline (${chk.out.trim()})`);
  cli(["schedule", "enable", "nap", "--state-dir", sd]);
  const q = drive(sd);
  check(q.rc === 0 && queueEntries(sd).length === 1 &&
    queueEntries(sd)[0].status === "done" && log(sd).join(",") === "nap-run",
    `D OK: re-enable fires the accumulated timer once (${q.out.trim()})`);
  const rem = cli(["schedule", "remove", "nap", "--state-dir", sd]);
  check(rem.rc === 0 && listSchedules(sd).length === 0,
    `D OK: remove drops the schedule, history stays (${rem.out.trim()})`);
}
{
  const sd = stateDirFor("d-isolation");
  // Bad input for the workflow (label must be a string): the
  // firing fails named, advances nothing, blocks nobody.
  const bad = cli([
    "schedule", "add", "badinput", "--run", WORKFLOW, "--in", "1s",
    "--input", JSON.stringify({ counterFile: path.join(sd, "counter.txt"), mode: "exec", label: 42 }),
    "--adapter", "direct", "--state-dir", sd,
  ]);
  addSchedule(sd, "fine", ["--in", "1s"]);
  check(bad.rc === 0, `D OK: isolation schedules added`);
  await sleep(1400);
  const chk = cli(["schedule", "check", "--json", "--state-dir", sd]);
  const outcomes = JSON.parse(chk.out);
  const badOutcome = outcomes.find((o: any) => o.schedule === "badinput");
  const fineOutcome = outcomes.find((o: any) => o.schedule === "fine");
  const stored = listSchedules(sd);
  const badStored = stored.find((s: any) => s.name === "badinput");
  check(chk.rc === 1 && badOutcome?.kind === "failed" &&
    fineOutcome?.kind === "fired" &&
    badStored.fireCount === 0 && badStored.lastError &&
    !badStored.completedAt,
    `D OK: failed firing named, not advanced, other schedule fired (${chk.out.trim().slice(0, 300)})`);
  const q = drive(sd);
  check(log(sd).join(",") === "fine-run",
    `D OK: only the good schedule's run executed (log=${log(sd)} rc=${q.rc})`);
}
{
  const sd = stateDirFor("d-collision");
  addSchedule(sd, "clash", ["--in", "1s"]);
  const stored = listSchedules(sd)[0];
  const hash = crypto.createHash("sha256")
    .update(JSON.stringify(["clash", 1, stored.nextFireAt])).digest("hex").slice(0, 12);
  const runId = `schedule-clash-1-${hash}`;
  const hand = cli([
    "run", WORKFLOW, "--run-id", runId, "--adapter", "direct",
    "--input", inputFor(sd, "hand-run"), "--state-dir", sd,
  ]);
  await sleep(1400);
  const chk = cli(["schedule", "check", "--state-dir", sd]);
  const after = listSchedules(sd)[0];
  check(hand.rc === 0 && chk.rc === 1 && chk.out.includes("already exists without") &&
    after.fireCount === 0 && !after.completedAt && queueEntries(sd).length === 1,
    `D OK: runId collision fails named, state not advanced (${chk.out.trim().slice(0, 240)})`);
}
{
  const sd = stateDirFor("d-corrupt");
  addSchedule(sd, "keepme", ["--in", "1h"]);
  fs.writeFileSync(path.join(sd, "schedules.json"), "{corrupt");
  const list = cli(["schedule", "list", "--state-dir", sd]);
  const add = addSchedule(sd, "another", ["--in", "1h"]);
  const hand = cli([
    "run", WORKFLOW, "--run-id", "hand1", "--adapter", "direct",
    "--input", inputFor(sd, "hand-run"), "--state-dir", sd,
  ]);
  const q = drive(sd);
  check(list.rc === 1 && /corrupt/.test(list.err + list.out) &&
    add.rc === 1 &&
    fs.readFileSync(path.join(sd, "schedules.json"), "utf8") === "{corrupt" &&
    hand.rc === 0 && q.rc === 0 && latestEntry(sd, "hand1")?.status === "done" &&
    (q.err + q.out).includes("schedule check failed"),
    `D OK: corrupt store named, not overwritten, drive still completes (${q.err.trim().slice(0, 200)})`);
}
{
  const sd = stateDirFor("d-concurrent");
  addSchedule(sd, "race", ["--in", "1s"]);
  await sleep(1400);
  const [r1, r2] = await Promise.all([
    cliAsync(["schedule", "check", "--state-dir", sd]),
    cliAsync(["schedule", "check", "--state-dir", sd]),
  ]);
  const entries = queueEntries(sd);
  const stored = listSchedules(sd)[0];
  check(entries.length === 1 && stored.fireCount === 1,
    `D OK: concurrent checks start one run (entries=${entries.length} fires=${stored.fireCount} rc=${r1.rc}/${r2.rc})`);
  const q = drive(sd);
  check(q.rc === 0 && log(sd).join(",") === "race-run",
    `D OK: raced timer executed once (log=${log(sd)})`);
}

// ---------------------------------------------------------------- E. sleep wake after kill
{
  const sd = stateDirFor("e-sleep-kill");
  const auto = cli([
    "automation", "add", "wakewatch", "--on", "timer-fired", "--run", WORKFLOW,
    "--input", inputFor(sd, "wake-auto", "timer {{runId}}"),
    "--adapter", "direct", "--state-dir", sd,
  ]);
  const sub = cli([
    "run", TIMER_WORKFLOW, "--run-id", "sleeper", "--adapter", "direct",
    "--clock", "real",
    "--input", JSON.stringify({ counterFile: path.join(sd, "counter.txt"), mode: "sleep", sleepMs: 4000 }),
    "--state-dir", sd,
  ]);
  check(auto.rc === 0 && sub.rc === 0, `E OK: automation + sleeper submitted (${sub.err.trim()})`);
  const driver = spawn(BUN, [path.join(ROOT, "src", "cli.ts"),
    "queue", "run", "--adapter", "direct", "--clock", "real", "--state-dir", sd],
    { env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" } });
  const sawDeadline = await waitFor(
    () => journal(sd, "sleeper").some((e) => e.event === "sleep-deadline"),
    30000, "sleep-deadline journaled");
  const deadlineEv = journal(sd, "sleeper").find((e) => e.event === "sleep-deadline");
  driver.kill("SIGKILL");
  await new Promise((r) => driver.on("close", r));
  check(sawDeadline && log(sd).join(",") === "sleep-before",
    `E OK: driver killed mid-sleep, after-marker not run (log=${log(sd)})`);
  const query1 = cli(["query", "sleeper", "--state-dir", sd]);
  const pending1 = query1.rc === 0 ? JSON.parse(query1.out).pendingTimer : null;
  check(pending1?.type === "sleep" && pending1.deadline === deadlineEv.deadline,
    `E OK: query shows pending sleep timer cross-shift (${JSON.stringify(pending1)})`);
  // Deadline passes while no driver exists.
  const waitMs = Math.max(0, Date.parse(deadlineEv.deadline) - Date.now()) + 400;
  await sleep(waitMs);
  const query2 = cli(["query", "sleeper", "--state-dir", sd]);
  const pending2 = query2.rc === 0 ? JSON.parse(query2.out).pendingTimer : null;
  check(pending2?.overdue === true,
    `E OK: pending timer overdue after downtime (${JSON.stringify(pending2)})`);
  const q = drive(sd, ["--clock", "real"]);
  const entries = queueEntries(sd);
  const timerEvents = journal(sd, "sleeper").filter((e) => e.event === "timer-fired");
  check(q.rc === 0 && latestEntry(sd, "sleeper")?.status === "done" &&
    log(sd).filter((l) => l === "sleep-before").length === 1 &&
    log(sd).filter((l) => l === "sleep-after").length === 1 &&
    log(sd).filter((l) => l === "wake-auto").length === 1 &&
    timerEvents.length === 1,
    `E OK: timer fired once after kill — wake exec once, timer-fired once, automation once (log=${log(sd)} entries=${entries.map((e) => `${e.runId}:${e.status}`)})`);
  const q2 = drive(sd, ["--clock", "real"]);
  check(q2.rc === 0 && log(sd).length === 3 &&
    journal(sd, "sleeper").filter((e) => e.event === "timer-fired").length === 1,
    `E OK: second drive fires nothing again (log=${log(sd)})`);
}

// ---------------------------------------------------------------- F. cron wake after kill + hostile timers
{
  const sd = stateDirFor("f-cron-kill");
  const at = new Date(Date.now() + 120000).toISOString();
  const sub = cli([
    "run", TIMER_WORKFLOW, "--run-id", "cronner", "--adapter", "direct",
    "--clock", "real",
    "--input", JSON.stringify({ counterFile: path.join(sd, "counter.txt"), mode: "cron", at }),
    "--state-dir", sd,
  ]);
  check(sub.rc === 0, `F OK: cron run submitted for ${at}`);
  const driver = spawn(BUN, [path.join(ROOT, "src", "cli.ts"),
    "queue", "run", "--adapter", "direct", "--clock", "real", "--state-dir", sd],
    { env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" } });
  const sawTrap = await waitFor(
    () => journal(sd, "cronner").some((e) => e.event === "trap" && e.type === "cron") &&
      log(sd).includes("cron-before"),
    90000, "cron trap suspended");
  driver.kill("SIGKILL");
  await new Promise((r) => driver.on("close", r));
  check(sawTrap && !log(sd).includes("cron-after"),
    `F OK: driver killed mid-cron-wait (log=${log(sd)})`);
  const query = cli(["query", "cronner", "--state-dir", sd]);
  const pending = query.rc === 0 ? JSON.parse(query.out).pendingTimer : null;
  check(pending?.type === "cron" && pending.deadline === at,
    `F OK: query shows pending cron timer (${JSON.stringify(pending)})`);
  await sleep(Math.max(0, Date.parse(at) - Date.now()) + 400);
  const q = drive(sd, ["--clock", "real"]);
  check(q.rc === 0 && latestEntry(sd, "cronner")?.status === "done" &&
    log(sd).filter((l) => l === "cron-before").length === 1 &&
    log(sd).filter((l) => l === "cron-after").length === 1 &&
    journal(sd, "cronner").filter((e) => e.event === "timer-fired").length === 1,
    `F OK: cron timer fired once after kill (log=${log(sd)})`);
}
{
  const sd = stateDirFor("f-hostile-timers");
  for (const mode of ["bad-sleep", "huge-sleep", "bad-cron"]) {
    const sub = cli([
      "run", TIMER_WORKFLOW, "--run-id", mode, "--adapter", "direct",
      "--input", JSON.stringify({ counterFile: path.join(sd, "counter.txt"), mode }),
      "--state-dir", sd,
    ]);
    const q = drive(sd);
    const entry = latestEntry(sd, mode);
    check(sub.rc === 0 && entry?.status === "failed" &&
      /TimerRefusal|timer not started/.test(entry.error ?? "") &&
      !log(sd).includes(`${mode}-after`),
      `F OK: hostile ${mode} refused named, after-exec never ran (error=${(entry?.error ?? "").slice(0, 160)} rc=${q.rc})`);
  }
}

console.log(
  FAILURES.length === 0
    ? `schedules: ${checks} checks, all OK`
    : `schedules: ${FAILURES.length}/${checks} FAILURES`,
);
process.exit(FAILURES.length === 0 ? 0 : 1);
