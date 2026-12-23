#!/usr/bin/env bun
/**
 * Durability modes (next-slices 2026-12-23 slice 6):
 * per-run sync/async tradeoff named at submit
 * (`agentts run --durability sync|async`).
 *
 *   A. Recorded + named: absent = sync default (no queue
 *      field, legacy-identical), explicit sync/async recorded
 *      on the entry; query/status/timeline name the mode and
 *      tradeoff in plain words.
 *   B. Hostile: garbage/unknown mode, duplicated flag,
 *      missing value, flag on wrong verbs (status/query/
 *      timeline/fork/replay/queue), host-direct garbage —
 *      refused named, nothing enqueued. Idempotency: same
 *      key + same mode duplicates, same key + other mode
 *      conflicts named.
 *   C. Flush boundary observable: async journal events
 *      buffer in-process (query bufferedEvents), flush at
 *      the batch bound and on flushDurability; sync writes
 *      through immediately.
 *   D. Async clean exit: gate-held async run, driver exits
 *      cleanly — every record on disk; answer + fresh drive
 *      completes exactly once.
 *   E. Sync SIGKILL mid-exec: recorded step never re-runs,
 *      restart completes exactly once, no recovery event.
 *   F. Async SIGKILL, unflushed tail: journal on disk lacks
 *      the recorded step (tail loss observable), restart
 *      recovers named (durability-recovery), unrecorded step
 *      re-runs (the named tradeoff), run completes.
 *   G. Async SIGKILL after a clean-exit flush: recorded
 *      steps never duplicate, gate answer reused, recovery
 *      named, completes exactly once for recorded work.
 *   H. Torn tail: a partial journal line after the kill is
 *      quarantined named, recovery still completes.
 *   I. Inheritance: continue-as-new successor, detached
 *      child, fork, and replay inherit async; sync child
 *      completes under an async parent.
 *   J. Mock leg + cancel: async completes under mock with
 *      the journal flushed; cancelling a held async run
 *      lands the cancel record on disk before the ack.
 *
 *   DURABILITY_WORKDIR=<dir> bun tests/test-durability.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  ASYNC_JOURNAL_BATCH_EVENTS,
  Host,
  HostRefusalError,
  validateDurabilityMode,
} from "../src/host";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-durability.ts");
const WORKDIR =
  process.env.DURABILITY_WORKDIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), "durability-"));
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
function cliAsync(args: string[]) {
  const p = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
    detached: true,
  });
  let out = "";
  let err = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (err += d));
  const done = new Promise<{ rc: number; out: string; err: string }>((resolve) => {
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err }));
  });
  return { done, pid: p.pid ?? -1 };
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function submit(
  sd: string,
  runId: string,
  input: Record<string, unknown>,
  opts: { adapter?: string; extraArgs?: string[] } = {},
): { rc: number; out: string; err: string } {
  return cli([
    "run", WORKFLOW, "--run-id", runId,
    "--adapter", opts.adapter ?? "direct",
    "--input", JSON.stringify(input),
    ...(opts.extraArgs ?? []),
    "--state-dir", sd,
  ]);
}
function drive(sd: string, adapter = "direct"): { rc: number; out: string; err: string } {
  return cli(["queue", "run", "--adapter", adapter, "--state-dir", sd]);
}
function latestEntry(sd: string, runId: string): any {
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  return [...q].reverse().find((e: any) => e.runId === runId);
}
function queueCount(sd: string): number {
  const p = path.join(sd, "queue.json");
  if (!fs.existsSync(p)) return 0;
  return JSON.parse(fs.readFileSync(p, "utf8")).length;
}
function journalFile(sd: string, runId: string): string | null {
  const dir = path.join(sd, "journals");
  if (!fs.existsSync(dir)) return null;
  const f = fs.readdirSync(dir).find((n) => n.includes(runId) && n.endsWith(".journal"));
  return f ? path.join(dir, f) : null;
}
function journalEvents(sd: string, runId: string): any[] {
  const f = journalFile(sd, runId);
  if (!f) return [];
  const out: any[] = [];
  for (const line of fs.readFileSync(f, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* torn line: counted by the torn-tail leg directly */
    }
  }
  return out;
}
function counterLines(file: string): string[] {
  return fs.existsSync(file)
    ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean)
    : [];
}
const count = (lines: string[], label: string): number =>
  lines.filter((l) => l === label).length;
function query(sd: string, runId: string): any {
  const r = cli(["query", runId, "--state-dir", sd]);
  return r.rc === 0 ? JSON.parse(r.out) : { __rc: r.rc, __err: r.err };
}
async function waitFor(cond: () => boolean, what: string): Promise<boolean> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (cond()) return true;
    await sleep(50);
  }
  check(false, `timeout waiting for: ${what}`);
  return false;
}
async function killDriver(sd: string, counterFile: string): Promise<void> {
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--state-dir", sd]);
  const saw = await waitFor(
    () => counterLines(counterFile).includes("b-start"),
    "slow exec b in flight",
  );
  check(saw, `kill leg: slow exec in flight before SIGKILL (${counterLines(counterFile).join(",")})`);
  try {
    process.kill(-driver.pid, "SIGKILL");
  } catch {
    /* already gone */
  }
  await driver.done;
}

// ---------------------------------------------------------------- A
const sdA = stateDirFor("recorded");
{
  const cf = path.join(sdA, "counter.txt");
  const input = { mode: "steps", counterFile: cf, slowSec: 0 };
  check(submit(sdA, "def1", input).rc === 0, "A OK: default submit");
  const syncSub = submit(sdA, "sync1", input, { extraArgs: ["--durability", "sync"] });
  check(syncSub.rc === 0 && /durability: sync \(the default/.test(syncSub.out),
    `A OK: explicit sync named at submit (${syncSub.out.trim().split("\n").pop()})`);
  const asyncSub = submit(sdA, "async1", input, { extraArgs: ["--durability", "async"] });
  check(asyncSub.rc === 0 && /durability: async \(journal records are batched/.test(asyncSub.out) &&
      /clean exit loses nothing/.test(asyncSub.out) && /kill may lose the unflushed tail/.test(asyncSub.out),
    "A OK: async tradeoff named at submit in plain words");
  check(latestEntry(sdA, "def1")?.durability === undefined,
    "A OK: default run carries no durability field (legacy-identical, sync)");
  check(latestEntry(sdA, "sync1")?.durability === "sync" &&
      latestEntry(sdA, "async1")?.durability === "async",
    "A OK: named modes recorded on the queue entries");
  check(query(sdA, "def1").durability?.mode === "sync" &&
      query(sdA, "async1").durability?.mode === "async" &&
      query(sdA, "async1").durability?.bufferedEvents === 0 &&
      /batched/.test(query(sdA, "async1").durability?.detail ?? ""),
    "A OK: query names mode + tradeoff + buffered count");
  const stAsync = cli(["status", "async1", "--state-dir", sdA]);
  const stSync = cli(["status", "def1", "--state-dir", sdA]);
  check(/durability is async/.test(stAsync.out) && /durability is sync \(the default/.test(stSync.out),
    "A OK: status names async and sync-default plainly");
  const tl = cli(["timeline", "async1", "--state-dir", sdA]);
  check(/Durability: async/.test(tl.out), "A OK: timeline names async durability");
  check(drive(sdA).rc === 0 &&
      ["def1", "sync1", "async1"].every((id) => latestEntry(sdA, id)?.status === "done"),
    "A OK: all three modes drive to done");
  check(journalEvents(sdA, "async1").some(
      (e) => e.event === "lifecycle" && e.lifecycle === "completed"),
    "A OK: completed async journal fully on disk (terminal flush)");
}

// ---------------------------------------------------------------- B
{
  const sd = stateDirFor("hostile");
  const cf = path.join(sd, "counter.txt");
  const input = { mode: "steps", counterFile: cf, slowSec: 0 };
  const before = queueCount(sd);
  const hostile: [string, string[]][] = [
    ["garbage mode", ["--durability", "eventual"]],
    ["empty mode", ["--durability", ""]],
    ["case mode", ["--durability", "ASYNC"]],
    ["duplicated flag", ["--durability", "async", "--durability", "sync"]],
    ["missing value", ["--durability"]],
    ["flag as value", ["--durability", "--keep"]],
  ];
  for (const [label, extra] of hostile) {
    const r = submit(sd, `h-${label}`, input, { extraArgs: extra });
    check(r.rc === 1 && /durability refused/.test(r.err),
      `B OK: hostile ${label} refused named (${r.err.trim().slice(0, 120)})`);
  }
  check(queueCount(sd) === before, "B OK: hostile submits enqueued nothing");
  check(submit(sd, "victim", input, { extraArgs: ["--durability", "async"] }).rc === 0,
    "B OK: victim async run submitted for wrong-verb legs");
  const wrongVerbs: [string, string[]][] = [
    ["status", ["status", "victim", "--durability", "sync"]],
    ["query", ["query", "victim", "--durability", "sync"]],
    ["timeline", ["timeline", "victim", "--durability", "sync"]],
    ["fork", ["fork", "victim", "--at-trap", "0", "--durability", "sync"]],
    ["replay", ["replay", "victim", "--durability", "sync"]],
    ["queue run", ["queue", "run", "--durability", "sync"]],
    ["cancel", ["cancel", "victim", "--durability", "sync"]],
  ];
  for (const [label, args] of wrongVerbs) {
    const r = cli([...args, "--state-dir", sd]);
    check(r.rc === 1 && /durability refused/.test(r.err) && /submit flag/.test(r.err),
      `B OK: --durability on ${label} refused named, nothing done`);
  }
  check(latestEntry(sd, "victim")?.status === "queued" &&
      latestEntry(sd, "victim")?.durability === "async",
    "B OK: wrong-verb refusals changed nothing (still queued async)");

  // Host-direct refusals (no CLI in between).
  const host = new Host({ stateDir: sd });
  const hostHostile: [string, () => unknown][] = [
    ["validate garbage", () => validateDurabilityMode("eventual")],
    ["validate number", () => validateDurabilityMode(3)],
    ["validate null", () => validateDurabilityMode(null)],
    ["enqueue garbage", () => host.enqueue(WORKFLOW, "h-direct", { durability: "eventual" as never })],
    ["submit garbage", () => host.submit(WORKFLOW, { runId: "h-direct2", durability: "eventual" as never })],
  ];
  for (const [label, fn] of hostHostile) {
    let refused = false;
    try {
      fn();
    } catch (e) {
      refused = e instanceof HostRefusalError && /durability refused/.test(e.message) &&
        /nothing submitted/.test(e.message);
    }
    check(refused, `B OK: host-direct ${label} refuses named`);
  }
  check(!latestEntry(sd, "h-direct") && !latestEntry(sd, "h-direct2"),
    "B OK: host-direct refusals enqueued nothing");

  // Idempotency: the mode is part of the request.
  const keyed = { extraArgs: ["--idempotency-key", "dur-key", "--durability", "async"] };
  const first = submit(sd, "keyed1", input, keyed);
  const dup = cli(["run", WORKFLOW, "--adapter", "direct", "--input", JSON.stringify(input),
    "--idempotency-key", "dur-key", "--durability", "async", "--state-dir", sd]);
  check(first.rc === 0 && dup.rc === 0 && /idempotent duplicate/.test(dup.out) &&
      /keyed1/.test(dup.out),
    "B OK: same key + same mode returns the existing run named duplicate");
  const conflict = cli(["run", WORKFLOW, "--adapter", "direct", "--input", JSON.stringify(input),
    "--idempotency-key", "dur-key", "--durability", "sync", "--state-dir", sd]);
  check(conflict.rc === 1 && /idempotency-key conflict/.test(conflict.err),
    "B OK: same key + different mode conflicts named, nothing enqueued");
}

// ---------------------------------------------------------------- C
{
  const sd = stateDirFor("buffer");
  const host = new Host({ stateDir: sd });
  host.enqueue(WORKFLOW, "buf-async", { durability: "async" });
  host.enqueue(WORKFLOW, "buf-sync", {});
  host.journalEvent("buf-sync", { event: "probe", n: 0 });
  check(journalEvents(sd, "buf-sync").length === 1,
    "C OK: sync journal event on disk immediately");
  const total = ASYNC_JOURNAL_BATCH_EVENTS + 8;
  for (let i = 0; i < total; i++) host.journalEvent("buf-async", { event: "probe", n: i });
  check(journalEvents(sd, "buf-async").length === ASYNC_JOURNAL_BATCH_EVENTS,
    `C OK: async flush at the batch bound (${ASYNC_JOURNAL_BATCH_EVENTS} on disk)`);
  check(host.durabilityBufferedEvents("buf-async") === 8 &&
      host.queryRun("buf-async").durability.bufferedEvents === 8,
    "C OK: buffered tail observable in-process and via query");
  check(host.flushDurability("buf-async") === 8 &&
      journalEvents(sd, "buf-async").length === total &&
      host.durabilityBufferedEvents("buf-async") === 0,
    "C OK: flushDurability lands the tail, buffer empty");
}

// ---------------------------------------------------------------- D
{
  const sd = stateDirFor("clean-exit");
  const cf = path.join(sd, "counter.txt");
  check(submit(sd, "gate1", { mode: "gate-steps", counterFile: cf, slowSec: 0 },
    { extraArgs: ["--durability", "async"] }).rc === 0, "D OK: async gate run submitted");
  check(drive(sd).rc === 0 && latestEntry(sd, "gate1")?.status === "held",
    "D OK: driver exits cleanly with the run held at the gate");
  const evs = journalEvents(sd, "gate1");
  check(evs.some((e) => e.event === "trap-result") &&
      evs.some((e) => e.event === "trap" && e.type === "gate"),
    "D OK: clean exit flushed every record (step a result + gate on disk)");
  check(count(counterLines(cf), "a") === 1, "D OK: step a ran once before the gate");
  const ans = cli(["deliver-gate", "gate1", JSON.stringify({ answer: "yes" }),
    "--state-dir", sd]);
  check(ans.rc === 0, `D OK: gate answer delivered (${ans.rc})`);
  check(drive(sd).rc === 0 && latestEntry(sd, "gate1")?.status === "done",
    "D OK: fresh drive completes the async run");
  const lines = counterLines(cf);
  check(count(lines, "a") === 1 && count(lines, "b") === 1 && count(lines, "c") === 1,
    `D OK: exactly once each after clean exit (${lines.join(",")})`);
  check(query(sd, "gate1").durability.recoveries === 0,
    "D OK: no recovery needed after a clean exit");
}

// ---------------------------------------------------------------- E
{
  const sd = stateDirFor("sync-kill");
  const cf = path.join(sd, "counter.txt");
  check(submit(sd, "sync-kill", { mode: "steps", counterFile: cf, slowSec: 30 }).rc === 0,
    "E OK: sync run submitted (default mode)");
  await killDriver(sd, cf);
  check(journalEvents(sd, "sync-kill").some((e) => e.event === "trap-result"),
    "E OK: sync journal on disk holds step a's recorded result after SIGKILL");
  check(drive(sd).rc === 0 && latestEntry(sd, "sync-kill")?.status === "done",
    "E OK: restart completes the sync run");
  const lines = counterLines(cf);
  check(count(lines, "a") === 1 && count(lines, "b") === 1 && count(lines, "c") === 1,
    `E OK: sync exactly once after SIGKILL (${lines.join(",")})`);
  check(!journalEvents(sd, "sync-kill").some((e) => e.event === "durability-recovery"),
    "E OK: no durability recovery for sync (journal never behind)");
}

// ---------------------------------------------------------------- F
{
  const sd = stateDirFor("async-kill");
  const cf = path.join(sd, "counter.txt");
  check(submit(sd, "async-kill", { mode: "steps", counterFile: cf, slowSec: 30 },
    { extraArgs: ["--durability", "async"] }).rc === 0, "F OK: async run submitted");
  await killDriver(sd, cf);
  check(!journalEvents(sd, "async-kill").some((e) => e.event === "trap-result"),
    "F OK: unflushed tail lost observably (no step result on disk after SIGKILL)");
  const st = cli(["status", "async-kill", "--state-dir", sd]);
  check(/durability is async/.test(st.out), "F OK: status still names async after the kill");
  const drv = drive(sd);
  check(drv.rc === 0 && /durability-recovery/.test(drv.err),
    `F OK: restart recovers named on stderr (${drv.err.trim().slice(0, 160)})`);
  check(latestEntry(sd, "async-kill")?.status === "done", "F OK: recovered run completes");
  const lines = counterLines(cf);
  check(count(lines, "a") === 2 && count(lines, "b") === 1 && count(lines, "c") === 1,
    `F OK: unrecorded step a re-ran (named tradeoff), b/c once (${lines.join(",")})`);
  const rec = journalEvents(sd, "async-kill").find((e) => e.event === "durability-recovery");
  check(!!rec && rec.durability === "async" && /buffered journal tail/.test(rec.reason ?? ""),
    "F OK: durability-recovery journaled with the reason");
  check(query(sd, "async-kill").durability.recoveries === 1,
    "F OK: query counts the recovery");
  const tl = cli(["timeline", "async-kill", "--state-dir", sd]);
  check(/async durability recovery/.test(tl.out), "F OK: timeline names the recovery plainly");
}

// ---------------------------------------------------------------- G
{
  const sd = stateDirFor("async-kill-recorded");
  const cf = path.join(sd, "counter.txt");
  check(submit(sd, "async-rec", { mode: "gate-steps", counterFile: cf, slowSec: 30 },
    { extraArgs: ["--durability", "async"] }).rc === 0, "G OK: async gate run submitted");
  check(drive(sd).rc === 0 && latestEntry(sd, "async-rec")?.status === "held",
    "G OK: clean-exit flush at the gate (step a + gate recorded)");
  check(cli(["deliver-gate", "async-rec", JSON.stringify({ answer: "yes" }),
    "--state-dir", sd]).rc === 0, "G OK: gate answer delivered");
  await killDriver(sd, cf);
  const evs = journalEvents(sd, "async-rec");
  check(evs.some((e) => e.event === "trap-result"),
    "G OK: recorded step a result survives the kill on disk");
  check(!evs.some((e) => e.event === "trap" && e.ordinal >= 2),
    "G OK: unflushed tail (slow step trap) missing on disk");
  const drv = drive(sd);
  check(drv.rc === 0 && /durability-recovery/.test(drv.err) &&
      latestEntry(sd, "async-rec")?.status === "done",
    "G OK: restart recovers named and completes (gate answer reused, no re-hold)");
  const lines = counterLines(cf);
  check(count(lines, "a") === 1 && count(lines, "b") === 1 && count(lines, "c") === 1,
    `G OK: recorded steps never duplicate (${lines.join(",")})`);
}

// ---------------------------------------------------------------- H
{
  const sd = stateDirFor("torn");
  const cf = path.join(sd, "counter.txt");
  check(submit(sd, "torn1", { mode: "steps", counterFile: cf, slowSec: 30 },
    { extraArgs: ["--durability", "async"] }).rc === 0, "H OK: async run submitted");
  await killDriver(sd, cf);
  // Simulate a torn flush: a partial final line, no newline.
  const jf = journalFile(sd, "torn1") ??
    path.join(sd, "journals", "torn1.journal");
  fs.mkdirSync(path.dirname(jf), { recursive: true });
  fs.appendFileSync(jf, '{"event":"trap-result","trapId":"torn1/trap-0","resu');
  const drv = drive(sd);
  check(drv.rc === 0 && latestEntry(sd, "torn1")?.status === "done",
    "H OK: torn tail does not crash recovery; run completes");
  const corruptionLog = path.join(sd, "corruption.log");
  check(/CORRUPT JOURNAL/.test(drv.err) ||
      (fs.existsSync(corruptionLog) && /journal-line/.test(fs.readFileSync(corruptionLog, "utf8"))),
    "H OK: torn line quarantined named (stderr / corruption.log)");
  check(journalEvents(sd, "torn1").some((e) => e.event === "durability-recovery"),
    "H OK: recovery named alongside the quarantine");
  const lines = counterLines(cf);
  check(count(lines, "a") === 2 && count(lines, "b") === 1 && count(lines, "c") === 1,
    `H OK: consistent outcome after torn tail (${lines.join(",")})`);
}

// ---------------------------------------------------------------- I
{
  const sd = stateDirFor("inherit");
  const cf = path.join(sd, "counter.txt");
  check(submit(sd, "can1", { mode: "can", counterFile: cf, n: 0 },
    { extraArgs: ["--durability", "async"] }).rc === 0, "I OK: async CAN run submitted");
  check(submit(sd, "parent1", { mode: "child", counterFile: cf },
    { extraArgs: ["--durability", "async"] }).rc === 0, "I OK: async parent submitted");
  check(submit(sd, "syncparent", { mode: "sync-child", counterFile: cf },
    { extraArgs: ["--durability", "async"] }).rc === 0, "I OK: async sync-child parent submitted");
  check(submit(sd, "inh1", { mode: "steps", counterFile: cf, slowSec: 0 },
    { extraArgs: ["--durability", "async"] }).rc === 0, "I OK: async fork/replay source submitted");
  check(drive(sd).rc === 0, "I OK: drive completes the inheritance set");
  const successor = latestEntry(sd, "can1-can-1");
  check(successor?.durability === "async" && successor?.status === "done",
    `I OK: continue-as-new successor inherits async (${JSON.stringify(successor?.durability)})`);
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  const child = [...q].reverse().find((e: any) => e.child?.parentRunId === "parent1");
  check(child?.durability === "async" && child?.status === "done",
    `I OK: detached child inherits async (${child?.runId} ${child?.durability})`);
  check(latestEntry(sd, "syncparent")?.status === "done" &&
      count(counterLines(cf), "sync-child") === 1,
    "I OK: sync child completes under the async parent exactly once");
  const fork = cli(["fork", "inh1", "--at-trap", "1", "--state-dir", sd]);
  check(fork.rc === 0 && latestEntry(sd, "inh1-fork-at-1")?.durability === "async",
    "I OK: fork inherits async");
  const replay = cli(["replay", "inh1", "--state-dir", sd]);
  check(replay.rc === 0 && latestEntry(sd, "inh1-replay")?.durability === "async",
    "I OK: replay inherits async");
  check(drive(sd).rc === 0 &&
      latestEntry(sd, "inh1-fork-at-1")?.status === "done" &&
      latestEntry(sd, "inh1-replay")?.status === "done",
    "I OK: inherited-async fork and replay drive to done");
}

// ---------------------------------------------------------------- J
{
  const sd = stateDirFor("mock-cancel");
  const cf = path.join(sd, "counter.txt");
  check(submit(sd, "mock1", { mode: "mock-pure", counterFile: cf },
    { adapter: "mock", extraArgs: ["--durability", "async"] }).rc === 0,
    "J OK: async mock run submitted");
  check(drive(sd, "mock").rc === 0 && latestEntry(sd, "mock1")?.status === "done" &&
      journalEvents(sd, "mock1").some(
        (e) => e.event === "lifecycle" && e.lifecycle === "completed"),
    "J OK: async completes under mock, journal flushed");
  check(submit(sd, "cancel1", { mode: "gate-steps", counterFile: cf, slowSec: 0 },
    { extraArgs: ["--durability", "async"] }).rc === 0, "J OK: async gate run submitted");
  check(drive(sd).rc === 0 && latestEntry(sd, "cancel1")?.status === "held",
    "J OK: held at the gate");
  const cancel = cli(["cancel", "cancel1", "--reason", "durability test", "--state-dir", sd]);
  check(cancel.rc === 0 &&
      journalEvents(sd, "cancel1").some((e) => e.event === "run-cancelled"),
    "J OK: cancel record on disk before the ack (terminal flush)");
  const st = cli(["status", "cancel1", "--state-dir", sd]);
  check(/cancelled/.test(st.out) && /durability is async/.test(st.out),
    "J OK: status names cancelled + async");
}

console.log(
  FAILURES.length
    ? `FAIL durability: ${FAILURES.length}/${checks} checks failed`
    : `PASS durability: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
