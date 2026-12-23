#!/usr/bin/env bun
/**
 * Agent state-edit at gate (next-slices slice 5).
 *
 * A workflow publishes its working state with setRunState()
 * and re-reads it with getRunState(); while the run is HELD
 * an agent/human edits it (`agentts state edit <runId>
 * '<patch>'`, value sets / null deletes), the diff is
 * journaled (state-edited, before/after per changed key),
 * and the resumed workflow observes the edited document.
 * The document is journal-derived — no extra store — so it
 * survives restarts and driver kills.
 *
 *   A. Happy path: publish -> gate held -> show (exit 2,
 *      editable) -> edit (diff + document returned, exit 2,
 *      still held) -> second edit accumulates -> answer
 *      delivered makes further edits refuse (queued) ->
 *      resume drives to done observing the edited state;
 *      journal diff, query runState/stateEdits, timeline
 *      keys-only line all agree.
 *   B. Signal gate: edit while signal-held, inbox resume,
 *      observed edited.
 *   C. Hostile patches on a held run: bad JSON, non-object,
 *      empty, secret-named (top + nested), prototype keys,
 *      bad key syntax, oversize string, key-cap overflow,
 *      no-op, unknown flag, missing/extra args, dup --by —
 *      all refused named, nothing journaled, state
 *      unchanged, no secret value in any state event; a
 *      valid edit still lands after the refusals.
 *   D. Status refusals: queued / running / done / cancelled
 *      / unknown runs refuse named with their status.
 *   E. Namespace: cross-namespace show/edit answer exactly
 *      like unknown; edit at home works and resumes.
 *   F. In-workflow hostile: secret/bad/oversize/non-object
 *      setRunState + direct-trap garbage refused named
 *      StateEditRefusal, nothing journaled, run recovers.
 *   G. Cross-shift kill: edit while held, resume, driver
 *      SIGKILLed mid-exec, edited state still shows,
 *      restart finishes exactly once observing the edit.
 *   H. Mock: mock-pure set/get host-owned; mock gate held
 *      + edit + resume observes the edit.
 *   I. Fork: a fork of a held edited run inherits the
 *      edited document + edit history and observes it.
 *   J. Bound snapshot locals: bindRunState locals object
 *      refreshed in place on gate resume — edited plan /
 *      attempts / deleted note / added key / nested cfg all
 *      observed via locals with NO getRunState() re-read;
 *      plain copy stays draft (named residual); binding
 *      journaled + named on show/edit/query/timeline.
 *   K. Bound signal gate + local mutation: signal-held edit
 *      lands in locals; mutating the bound object publishes
 *      nothing — journal document wins at resume refresh.
 *   L. Hostile bound: secret/bad/non-object bind + direct
 *      trap bind garbage refused named, nothing journaled;
 *      hostile patches on a bound held run refuse, valid
 *      edit still lands in locals.
 *   M. Namespace bound: cross-namespace show/edit unknown,
 *      no bound/state leak; home edit lands in locals.
 *   N. Cross-shift kill bound: edit, resume, SIGKILL
 *      mid-exec, bound state survives, restart exactly once.
 *   O. Mock bound: mock-held edit observed in locals.
 *   P. Replay bound: replay honors the recorded edit and
 *      the replay's bound locals refresh to it; diff
 *      identical, edited fields named honored.
 *   Q. Fork bound: fork of a held edited bound run inherits
 *      binding + edited document, locals observe it.
 *
 * Every leg drives through fresh CLI processes over a state
 * dir, so cross-shift is by construction, not a special case.
 *
 *   STATE_EDIT_WORKDIR=<dir> bun tests/test-state-edit.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-state-edit.ts");
const WORKDIR =
  process.env.STATE_EDIT_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "state-edit-"));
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
function cliAsync(args: string[], detached = false) {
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
  return { done, pid: p.pid ?? -1 };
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
function submit(
  sd: string,
  runId: string,
  mode: string,
  opts: { adapter?: string; namespace?: string } = {},
): { rc: number; out: string; err: string } {
  return cli([
    "run", WORKFLOW, "--run-id", runId,
    "--adapter", opts.adapter ?? "direct",
    "--gates", "hold",
    "--input", JSON.stringify({ mode, counterFile: path.join(sd, "counter.txt") }),
    ...(opts.namespace ? ["--namespace", opts.namespace] : []),
    "--state-dir", sd,
  ]);
}
function drive(sd: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli([
    "queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    ...(opts.namespace ? ["--namespace", opts.namespace] : []),
    "--state-dir", sd,
  ]);
}
function result(sd: string, runId: string, namespace?: string): any {
  const r = cli(["result", runId, ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return { __raw: r.out, __err: r.err, __rc: r.rc }; }
}
function queueStatus(sd: string, runId: string): string | undefined {
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  const entries = (Array.isArray(q) ? q : q.entries).filter((e: any) => e.runId === runId);
  return entries[entries.length - 1]?.status;
}
function journalEvents(sd: string, runId: string): any[] {
  const p = path.join(sd, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}
function stateShow(sd: string, runId: string, namespace?: string) {
  const r = cli(["state", runId, ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
  let parsed: any = null;
  try { parsed = JSON.parse(r.out); } catch { /* refusal */ }
  return { ...r, parsed };
}
function stateEdit(sd: string, runId: string, patch: string, extra: string[] = []) {
  const r = cli(["state", "edit", runId, patch, ...extra, "--state-dir", sd]);
  let parsed: any = null;
  try { parsed = JSON.parse(r.out); } catch { /* refusal */ }
  return { ...r, parsed };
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

// ---------------------------------------------------------------- A
{
  const sd = stateDirFor("happy");
  check(submit(sd, "gate1", "gate").rc === 0, `A OK: gate run submitted`);
  const drv = drive(sd);
  check(drv.rc === 0 && queueStatus(sd, "gate1") === "held",
    `A OK: drive parks the run held at the gate (rc ${drv.rc} status ${queueStatus(sd, "gate1")})`);
  const show = stateShow(sd, "gate1");
  check(show.rc === 2 && show.parsed?.editable === true && show.parsed?.status === "held" &&
      JSON.stringify(show.parsed?.state) === JSON.stringify({ plan: "draft", attempts: 1, note: "orig" }) &&
      show.parsed?.edits?.length === 0,
    `A OK: state show exit 2 editable with the published document (${show.rc} ${JSON.stringify(show.parsed?.state)})`);
  const inboxList = cli(["inbox", "--state-dir", sd]);
  check(inboxList.rc === 2 && inboxList.out.includes("edit state: agentts state edit gate1"),
    `A OK: inbox item names the state-edit verb`);
  const edit = stateEdit(sd, "gate1",
    JSON.stringify({ plan: "revised", attempts: 2, note: null, extra: true }),
    ["--by", "brandon"]);
  check(edit.rc === 2 && edit.parsed?.status === "held" &&
      JSON.stringify(edit.parsed?.state) ===
        JSON.stringify({ plan: "revised", attempts: 2, extra: true }) &&
      edit.parsed?.diff?.plan?.before === "draft" && edit.parsed?.diff?.plan?.after === "revised" &&
      edit.parsed?.diff?.note?.before === "orig" && edit.parsed?.diff?.note?.after === null &&
      edit.parsed?.diff?.extra?.before === null && edit.parsed?.diff?.extra?.after === true &&
      edit.parsed?.diff?.attempts?.before === 1 && edit.parsed?.diff?.attempts?.after === 2,
    `A OK: edit returns diff (set/delete/add) + document, exit 2 still held (${edit.rc} ${JSON.stringify(edit.parsed?.diff)})`);
  check(queueStatus(sd, "gate1") === "held",
    `A OK: edit does not resume — run stays held for its gate decision`);
  const edit2 = stateEdit(sd, "gate1", JSON.stringify({ plan: "final" }));
  check(edit2.rc === 2 && edit2.parsed?.diff?.plan?.before === "revised" &&
      edit2.parsed?.diff?.plan?.after === "final" &&
      Object.keys(edit2.parsed?.diff ?? {}).length === 1,
    `A OK: second edit diffs against the edited document, changed keys only`);
  const editedEvents = journalEvents(sd, "gate1").filter((e) => e.event === "state-edited");
  check(editedEvents.length === 2 && editedEvents[0].editedBy === "brandon" &&
      editedEvents[0].diff.plan.after === "revised" &&
      editedEvents[1].state.plan === "final",
    `A OK: both diffs journaled as state-edited with editor + document`);
  const q = cli(["query", "gate1", "--state-dir", sd]);
  const query = JSON.parse(q.out);
  check(query.runState?.plan === "final" && query.stateEdits?.length === 2 &&
      query.stateEdits[0].editedBy === "brandon" &&
      query.stateEdits[0].keys.join(",") === "attempts,extra,note,plan",
    `A OK: query surfaces runState + stateEdits keys (${JSON.stringify(query.stateEdits)})`);
  const tl = cli(["timeline", "gate1", "--state-dir", sd]);
  check(tl.rc === 0 && tl.out.includes("edited the held run's state before resume") &&
      tl.out.includes("brandon") && !tl.out.includes("revised"),
    `A OK: timeline names the edit + keys, never values`);
  const resume = cli(["inbox", "resume", "gate1", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  check(resume.rc === 0 && queueStatus(sd, "gate1") === "queued",
    `A OK: gate answer re-queues the edited run`);
  const late = stateEdit(sd, "gate1", JSON.stringify({ plan: "too-late" }));
  check(late.rc === 1 && late.err.includes("REFUSED") && late.err.includes("not held") &&
      late.err.includes("queued"),
    `A OK: edit after the answer is delivered refuses named (queued) (${late.rc})`);
  check(drive(sd).rc === 0 && queueStatus(sd, "gate1") === "done",
    `A OK: resumed run drives to done`);
  const r = result(sd, "gate1");
  check(r.answer === "approve" && r.value === "observed-final" &&
      JSON.stringify(JSON.parse(r.stateJson)) ===
        JSON.stringify({ plan: "final", attempts: 2, extra: true }) &&
      JSON.stringify(counter(sd)) === JSON.stringify(["observed-final"]),
    `A OK: workflow observed the edited state after resume (${r.value} ${r.stateJson})`);
  const showDone = stateShow(sd, "gate1");
  check(showDone.rc === 0 && showDone.parsed?.editable === false &&
      showDone.parsed?.status === "done" && showDone.parsed?.state?.plan === "final" &&
      showDone.parsed?.edits?.length === 2,
    `A OK: done run state still readable, not editable, exit 0`);
}

// ---------------------------------------------------------------- B
{
  const sd = stateDirFor("signal");
  submit(sd, "sig1", "signal");
  drive(sd);
  check(queueStatus(sd, "sig1") === "held", `B OK: signal run held`);
  const edit = stateEdit(sd, "sig1", JSON.stringify({ plan: "signal-revised" }));
  check(edit.rc === 2 && edit.parsed?.state?.plan === "signal-revised",
    `B OK: signal-held state edited`);
  const resume = cli(["inbox", "resume", "sig1", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  check(resume.rc === 0, `B OK: signal delivered via inbox (${resume.rc} ${resume.err.trim().slice(0, 120)})`);
  drive(sd);
  const r = result(sd, "sig1");
  check(r.value === "observed-signal-revised" && queueStatus(sd, "sig1") === "done",
    `B OK: signal resume observes the edit (${r.value})`);
}

// ---------------------------------------------------------------- C
{
  const sd = stateDirFor("hostile-patch");
  submit(sd, "h1", "gate");
  drive(sd);
  const manyKeys: Record<string, number> = {};
  for (let i = 0; i < 65; i++) manyKeys[`k${i}`] = i;
  const cases: [string, () => { rc: number; err: string }, RegExp][] = [
    ["bad-json", () => stateEdit(sd, "h1", "{nope"), /not valid JSON/],
    ["array-patch", () => stateEdit(sd, "h1", "[1,2]"), /patch must be a JSON object/],
    ["string-patch", () => stateEdit(sd, "h1", '"plan"'), /patch must be a JSON object/],
    ["empty-patch", () => stateEdit(sd, "h1", "{}"), /names no key/],
    ["secret-key", () => stateEdit(sd, "h1", '{"apiToken":"hunter2"}'), /names a secret/],
    ["nested-secret", () => stateEdit(sd, "h1", '{"cfg":{"password":"hunter2"}}'), /names a secret/],
    ["proto-key", () => stateEdit(sd, "h1", '{"__proto__":{"polluted":true}}'), /state key/],
    ["constructor-key", () => stateEdit(sd, "h1", '{"constructor":1}'), /prototype keys/],
    ["bad-key", () => stateEdit(sd, "h1", '{"no spaces":1}'), /is invalid/],
    ["oversize", () => stateEdit(sd, "h1", JSON.stringify({ blob: "x".repeat(9000) })), /max 8192/],
    ["key-cap", () => stateEdit(sd, "h1", JSON.stringify(manyKeys)), /max 64/],
    ["no-op", () => stateEdit(sd, "h1", '{"plan":"draft"}'), /changes nothing/],
    ["delete-absent-noop", () => stateEdit(sd, "h1", '{"ghost":null}'), /changes nothing/],
    ["unknown-flag", () => cli(["state", "edit", "h1", '{"plan":"x"}', "--bogus", "--state-dir", sd]), /unknown flag/],
    ["missing-patch", () => cli(["state", "edit", "h1", "--state-dir", sd]), /state refused/],
    ["extra-positional", () => cli(["state", "edit", "h1", '{"plan":"x"}', "extra", "--state-dir", sd]), /state refused/],
    ["dup-by", () => stateEdit(sd, "h1", '{"plan":"x"}', ["--by", "a", "--by", "b"]), /--by given 2 times/],
    ["by-no-value", () => cli(["state", "edit", "h1", '{"plan":"x"}', "--by", "--state-dir", sd]), /--by needs a name/],
    ["bogus-subcommand", () => cli(["state", "edit", "--state-dir", sd]), /state refused/],
  ];
  for (const [label, run, pattern] of cases) {
    const r = run();
    check(r.rc === 1 && pattern.test(r.err),
      `C HOSTILE OK: ${label} refused named (rc ${r.rc} ${r.err.trim().slice(0, 110)})`);
  }
  const events = journalEvents(sd, "h1");
  check(events.filter((e) => e.event === "state-edited").length === 0 &&
      queueStatus(sd, "h1") === "held",
    `C OK: no hostile patch journaled anything — still held, zero state-edited events`);
  const stateEventText = JSON.stringify(
    events.filter((e) => e.event === "state-set" || e.event === "state-edited"),
  );
  check(!stateEventText.includes("hunter2"),
    `C OK: no secret value in any state event (diff/journal leak check)`);
  const show = stateShow(sd, "h1");
  check(JSON.stringify(show.parsed?.state) ===
      JSON.stringify({ plan: "draft", attempts: 1, note: "orig" }),
    `C OK: state unchanged after every refusal`);
  const ok = stateEdit(sd, "h1", '{"plan":"after-hostile"}');
  check(ok.rc === 2 && ok.parsed?.state?.plan === "after-hostile",
    `C OK: a valid edit still lands after the refusals`);
}

// ---------------------------------------------------------------- D
{
  const sd = stateDirFor("status");
  submit(sd, "queued1", "gate");
  const queuedEdit = stateEdit(sd, "queued1", '{"plan":"x"}');
  check(queuedEdit.rc === 1 && queuedEdit.err.includes("not held") &&
      queuedEdit.err.includes("queued"),
    `D OK: queued (never parked) edit refused named`);
  const unknownEdit = stateEdit(sd, "ghost1", '{"plan":"x"}');
  const unknownShow = stateShow(sd, "ghost1");
  check(unknownEdit.rc === 1 && unknownEdit.err.includes("no run ghost1") &&
      unknownShow.rc === 1 && unknownShow.err.includes("no run ghost1"),
    `D OK: unknown run show/edit refused named`);
  drive(sd);
  cli(["inbox", "cancel", "queued1", "--reason", "no longer needed", "--state-dir", sd]);
  const cancelledEdit = stateEdit(sd, "queued1", '{"plan":"x"}');
  check(queueStatus(sd, "queued1") === "cancelled" && cancelledEdit.rc === 1 &&
      cancelledEdit.err.includes("cancelled"),
    `D OK: cancelled edit refused named with its status`);
  // done: reuse a fresh quick run
  submit(sd, "done1", "mock-pure");
  drive(sd);
  const doneEdit = stateEdit(sd, "done1", '{"plan":"x"}');
  check(queueStatus(sd, "done1") === "done" && doneEdit.rc === 1 &&
      doneEdit.err.includes("done"),
    `D OK: done edit refused named with its status`);
  // running: slow exec in flight under an async driver
  const sdRun = stateDirFor("running");
  submit(sdRun, "run1", "slow");
  const driver = cliAsync(
    ["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sdRun], true);
  const saw = await waitFor(
    () => counter(sdRun).includes("slow-start"), 60_000, "slow exec in flight");
  check(saw, `D OK: slow run in flight (counter=${counter(sdRun).join(",")})`);
  const runningEdit = stateEdit(sdRun, "run1", '{"plan":"mid-flight"}');
  check(runningEdit.rc === 1 && runningEdit.err.includes("running"),
    `D OK: running edit refused named (rc ${runningEdit.rc} ${runningEdit.err.trim().slice(0, 110)})`);
  const drv = await driver.done;
  const r = result(sdRun, "run1");
  check(drv.rc === 0 && JSON.parse(r.stateJson).plan === "draft",
    `D OK: running run finished with its unedited state (${r.stateJson})`);
}

// ---------------------------------------------------------------- E
{
  const sd = stateDirFor("namespace");
  check(cli(["namespace", "add", "proj-a", "--state-dir", sd]).rc === 0,
    `E OK: namespace proj-a added`);
  submit(sd, "ns1", "gate", { namespace: "proj-a" });
  drive(sd, { namespace: "proj-a" });
  check(queueStatus(sd, "ns1") === "held", `E OK: proj-a run held`);
  const crossShow = stateShow(sd, "ns1");
  const crossEdit = stateEdit(sd, "ns1", '{"plan":"cross"}');
  check(crossShow.rc === 1 && crossShow.err.includes("no run ns1") &&
      !crossShow.err.includes("proj-a") && !crossShow.out.includes("draft"),
    `E OK: cross-namespace show answers exactly like unknown (no state/namespace leak)`);
  check(crossEdit.rc === 1 && crossEdit.err.includes("no run ns1") &&
      !crossEdit.err.includes("proj-a"),
    `E OK: cross-namespace edit answers exactly like unknown`);
  const homeEdit = cli(["state", "edit", "ns1", '{"plan":"home-revised"}',
    "--namespace", "proj-a", "--state-dir", sd]);
  check(homeEdit.rc === 2 && homeEdit.out.includes("home-revised"),
    `E OK: edit at home lands (rc ${homeEdit.rc})`);
  cli(["inbox", "resume", "ns1", JSON.stringify({ answer: "approve" }),
    "--namespace", "proj-a", "--state-dir", sd]);
  drive(sd, { namespace: "proj-a" });
  const r = result(sd, "ns1", "proj-a");
  check(r.value === "observed-home-revised",
    `E OK: home resume observes the home edit (${r.value})`);
}

// ---------------------------------------------------------------- F
{
  const sd = stateDirFor("hostile-workflow");
  submit(sd, "hw1", "hostile");
  drive(sd);
  const r = result(sd, "hw1");
  const notes: string[] = r.notes ?? [];
  const noteFor = (label: string) => notes.find((n) => n.startsWith(`${label}:`)) ?? "";
  check(/StateEditRefusal:.*names a secret/.test(noteFor("secret-key")) &&
      /StateEditRefusal:.*names a secret/.test(noteFor("nested-secret")),
    `F OK: secret-named setRunState refused named in-workflow (${noteFor("secret-key").slice(0, 110)})`);
  check(/StateEditRefusal:.*is invalid/.test(noteFor("bad-key")) &&
      /StateEditRefusal:.*max 8192/.test(noteFor("oversize")) &&
      /StateEditRefusal:.*state object/.test(noteFor("non-object")),
    `F OK: bad-key/oversize/non-object setRunState refused named`);
  check(/StateEditRefusal:.*names a secret/.test(noteFor("direct-garbage-state")) &&
      /StateEditRefusal:.*unknown field/.test(noteFor("direct-unknown-field")) &&
      /StateEditRefusal:/.test(noteFor("direct-missing-state")),
    `F OK: direct-trap garbage refused named by the host, not just the helper`);
  check(noteFor("empty-before") === "empty-before:{}" &&
      JSON.parse(r.stateJson).plan === "draft" && r.value === "hostile-done",
    `F OK: refused sets journaled no state — getRunState was {} until the clean set`);
  const setEvents = journalEvents(sd, "hw1").filter((e) => e.event === "state-set");
  check(setEvents.length === 1 && !JSON.stringify(setEvents).includes("hunter2"),
    `F OK: exactly one state-set journaled (the clean one), no secret value in it`);
}

// ---------------------------------------------------------------- G
{
  const sd = stateDirFor("kill");
  submit(sd, "kill1", "kill");
  drive(sd);
  check(queueStatus(sd, "kill1") === "held", `G OK: kill leg held at the gate`);
  const edit = stateEdit(sd, "kill1", '{"plan":"kill-revised"}', ["--by", "agent"]);
  check(edit.rc === 2, `G OK: edit lands while held`);
  cli(["inbox", "resume", "kill1", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  const driver = cliAsync(
    ["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd], true);
  const saw = await waitFor(
    () => counter(sd).includes("observed-kill-revised"), 60_000,
    "resumed slow exec observing the edit");
  check(saw, `G OK: resumed exec observed the edited plan before the kill (counter=${counter(sd).join(",")})`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const show = stateShow(sd, "kill1");
  check(show.parsed?.state?.plan === "kill-revised" && show.parsed?.edits?.length === 1,
    `G OK: edited state + edit history survive the driver SIGKILL cross-shift`);
  const drv2 = drive(sd);
  const r = result(sd, "kill1");
  const lines = counter(sd);
  check(drv2.rc === 0 && queueStatus(sd, "kill1") === "done" &&
      JSON.parse(r.stateJson).plan === "kill-revised" &&
      lines.filter((l) => l === "kill-done").length === 1,
    `G OK: restart finishes exactly once observing the edit (${r.stateJson} counter=${lines.join(",")})`);
  check(journalEvents(sd, "kill1").filter((e) => e.event === "state-edited").length === 1,
    `G OK: exactly one state-edited across the kill`);
}

// ---------------------------------------------------------------- H
{
  const sd = stateDirFor("mock");
  submit(sd, "mock1", "mock-pure", { adapter: "mock" });
  drive(sd, { adapter: "mock" });
  const r1 = result(sd, "mock1");
  check(r1.value === "draft/draft/1",
    `H OK: mock setRunState/getRunState host-owned (${r1.value})`);
  submit(sd, "mock2", "gate", { adapter: "mock" });
  drive(sd, { adapter: "mock" });
  check(queueStatus(sd, "mock2") === "held", `H OK: mock gate held under --gates hold`);
  const edit = stateEdit(sd, "mock2", '{"plan":"mock-revised"}');
  check(edit.rc === 2, `H OK: mock-held state edited`);
  cli(["deliver-gate", "mock2", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  drive(sd, { adapter: "mock" });
  const r2 = result(sd, "mock2");
  check(queueStatus(sd, "mock2") === "done" &&
      JSON.parse(r2.stateJson).plan === "mock-revised",
    `H OK: mock resume observes the edit (${r2.stateJson})`);
}

// ---------------------------------------------------------------- I
{
  const sd = stateDirFor("fork");
  submit(sd, "fork-src", "gate");
  drive(sd);
  stateEdit(sd, "fork-src", '{"plan":"fork-revised"}');
  const fork = cli(["fork", "fork-src", "--at-trap", "1", "--as", "fork1", "--state-dir", sd]);
  check(fork.rc === 0, `I OK: fork of the held edited run enqueued (${fork.rc} ${fork.err.trim().slice(0, 140)})`);
  drive(sd);
  check(queueStatus(sd, "fork1") === "held", `I OK: fork parks at the same gate`);
  const show = stateShow(sd, "fork1");
  check(show.parsed?.state?.plan === "fork-revised" && show.parsed?.edits?.length === 1,
    `I OK: fork inherits the edited state document + edit history (${JSON.stringify(show.parsed?.state)})`);
  cli(["inbox", "resume", "fork1", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "fork1");
  check(r.value === "observed-fork-revised",
    `I OK: fork resume observes the inherited edit (${r.value})`);
}


// ---------------------------------------------------------------- J
{
  const sd = stateDirFor("bound-gate");
  check(submit(sd, "bound1", "bound-gate").rc === 0, `J OK: bound-gate run submitted`);
  drive(sd);
  check(queueStatus(sd, "bound1") === "held", `J OK: bound run held at the gate`);
  const show = stateShow(sd, "bound1");
  check(show.rc === 2 && show.parsed?.boundLocals === true &&
      show.parsed?.state?.plan === "draft",
    `J OK: state show names boundLocals with the published document (${JSON.stringify(show.parsed?.boundLocals)})`);
  const edit = stateEdit(sd, "bound1",
    JSON.stringify({ plan: "revised", attempts: 2, note: null, extra: true, cfg: { depth: 9 } }),
    ["--by", "brandon"]);
  check(edit.rc === 2 && edit.parsed?.boundLocals === true &&
      edit.parsed?.diff?.plan?.before === "draft" && edit.parsed?.diff?.plan?.after === "revised" &&
      edit.parsed?.diff?.cfg?.before?.depth === 1 && edit.parsed?.diff?.cfg?.after?.depth === 9 &&
      edit.parsed?.detail?.includes("bound snapshot locals refresh in place"),
    `J OK: edit journals before/after and names bound-locals refresh (${edit.parsed?.detail})`);
  const setEvents = journalEvents(sd, "bound1").filter((e) => e.event === "state-set");
  const editedEvents = journalEvents(sd, "bound1").filter((e) => e.event === "state-edited");
  check(setEvents.length === 1 && setEvents[0].boundLocals === true &&
      editedEvents.length === 1 && editedEvents[0].boundLocals === true &&
      editedEvents[0].diff.plan.after === "revised",
    `J OK: binding journaled on state-set and state-edited`);
  const query = JSON.parse(cli(["query", "bound1", "--state-dir", sd]).out);
  check(query.boundLocals === true && query.runState?.plan === "revised",
    `J OK: query surfaces boundLocals + edited document`);
  const tl = cli(["timeline", "bound1", "--state-dir", sd]);
  check(tl.rc === 0 && tl.out.includes("bound its snapshot locals") &&
      tl.out.includes("bound snapshot locals refresh in place") && !tl.out.includes("revised"),
    `J OK: timeline names binding + bound refresh, never values`);
  cli(["inbox", "resume", "bound1", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "bound1");
  check(queueStatus(sd, "bound1") === "done" &&
      r.value === "locals-revised-2-deleted-true-cfg9-plain-draft" &&
      JSON.stringify(JSON.parse(r.stateJson)) ===
        JSON.stringify({ plan: "revised", attempts: 2, cfg: { depth: 9 }, extra: true }) &&
      JSON.stringify(counter(sd)) === JSON.stringify(["locals-revised-2-deleted-true-cfg9-plain-draft"]),
    `J OK: bound locals observed the edit with no getRunState re-read; plain copy stayed draft (${r.value} ${r.stateJson})`);
}

// ---------------------------------------------------------------- K
{
  const sd = stateDirFor("bound-signal");
  submit(sd, "bsig1", "bound-signal");
  drive(sd);
  check(queueStatus(sd, "bsig1") === "held", `K OK: bound signal run held`);
  const edit = stateEdit(sd, "bsig1", JSON.stringify({ plan: "signal-revised" }));
  check(edit.rc === 2 && edit.parsed?.boundLocals === true, `K OK: bound signal-held edit lands`);
  cli(["inbox", "resume", "bsig1", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "bsig1");
  check(r.value === "locals-signal-revised-1-orig-noextra-cfg1-plain-draft",
    `K OK: signal resume refreshes bound locals (${r.value})`);

  const sdMut = stateDirFor("bound-mutation");
  submit(sdMut, "bmut1", "bound-mutation");
  drive(sdMut);
  const showMut = stateShow(sdMut, "bmut1");
  check(showMut.parsed?.state?.plan === "draft" && !("ghost" in (showMut.parsed?.state ?? {})),
    `K OK: local mutation of the bound object published nothing`);
  cli(["inbox", "resume", "bmut1", JSON.stringify({ answer: "approve" }), "--state-dir", sdMut]);
  drive(sdMut);
  const rMut = result(sdMut, "bmut1");
  check(rMut.value === "locals-draft-1-orig-noextra-cfg1-plain-draft",
    `K OK: journal document wins over local mutation at resume refresh (${rMut.value})`);
}

// ---------------------------------------------------------------- L
{
  const sd = stateDirFor("bound-hostile");
  submit(sd, "bh1", "bound-hostile");
  drive(sd);
  const r = result(sd, "bh1");
  const notes: string[] = r.notes ?? [];
  const noteFor = (label: string) => notes.find((n) => n.startsWith(`${label}:`)) ?? "";
  check(/StateEditRefusal:.*names a secret/.test(noteFor("bind-secret")) &&
      /StateEditRefusal:.*names a secret/.test(noteFor("bind-nested-secret")) &&
      /StateEditRefusal:.*is invalid/.test(noteFor("bind-bad-key")) &&
      /StateEditRefusal:.*state object/.test(noteFor("bind-non-object")),
    `L HOSTILE OK: secret/bad/non-object bindRunState refused named (${noteFor("bind-secret").slice(0, 100)})`);
  check(/StateEditRefusal:.*names a secret/.test(noteFor("direct-bind-secret")) &&
      /StateEditRefusal:.*unknown field/.test(noteFor("direct-bind-unknown-field")),
    `L HOSTILE OK: direct-trap bind garbage refused named by the host`);
  const setEvents = journalEvents(sd, "bh1").filter((e) => e.event === "state-set");
  check(noteFor("empty-before") === "empty-before:{}" &&
      setEvents.length === 1 && setEvents[0].boundLocals === true &&
      !JSON.stringify(setEvents).includes("hunter2") &&
      r.value === "bound-clean-draft",
    `L OK: refused binds journaled nothing; clean bind recovers, no secret in any state event`);

  const sdPatch = stateDirFor("bound-hostile-patch");
  submit(sdPatch, "bhp1", "bound-gate");
  drive(sdPatch);
  const secret = stateEdit(sdPatch, "bhp1", '{"apiToken":"hunter2"}');
  const noop = stateEdit(sdPatch, "bhp1", '{"plan":"draft"}');
  check(secret.rc === 1 && secret.err.includes("names a secret") &&
      noop.rc === 1 && noop.err.includes("changes nothing") &&
      journalEvents(sdPatch, "bhp1").filter((e) => e.event === "state-edited").length === 0 &&
      queueStatus(sdPatch, "bhp1") === "held",
    `L HOSTILE OK: secret/no-op patches on a bound held run refused, nothing journaled`);
  const ok = stateEdit(sdPatch, "bhp1", '{"plan":"after-hostile"}');
  check(ok.rc === 2 && ok.parsed?.boundLocals === true,
    `L OK: valid edit still lands on the bound run after refusals`);
  cli(["inbox", "resume", "bhp1", JSON.stringify({ answer: "approve" }), "--state-dir", sdPatch]);
  drive(sdPatch);
  check(result(sdPatch, "bhp1").value ===
      "locals-after-hostile-1-orig-noextra-cfg1-plain-draft",
    `L OK: bound locals observe the post-hostile edit`);
}

// ---------------------------------------------------------------- M
{
  const sd = stateDirFor("bound-namespace");
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  submit(sd, "bns1", "bound-gate", { namespace: "proj-a" });
  drive(sd, { namespace: "proj-a" });
  check(queueStatus(sd, "bns1") === "held", `M OK: proj-a bound run held`);
  const crossShow = stateShow(sd, "bns1");
  const crossEdit = stateEdit(sd, "bns1", '{"plan":"cross"}');
  check(crossShow.rc === 1 && crossShow.err.includes("no run bns1") &&
      !crossShow.err.includes("proj-a") && !crossShow.out.includes("draft") &&
      !crossShow.out.includes("boundLocals"),
    `M OK: cross-namespace bound show answers exactly like unknown (no state/binding leak)`);
  check(crossEdit.rc === 1 && crossEdit.err.includes("no run bns1") &&
      !crossEdit.err.includes("proj-a"),
    `M OK: cross-namespace bound edit answers exactly like unknown`);
  const homeEdit = cli(["state", "edit", "bns1", '{"plan":"home-revised"}',
    "--namespace", "proj-a", "--state-dir", sd]);
  check(homeEdit.rc === 2 && homeEdit.out.includes("home-revised") &&
      homeEdit.out.includes('"boundLocals": true'),
    `M OK: home bound edit lands and names the binding`);
  cli(["inbox", "resume", "bns1", JSON.stringify({ answer: "approve" }),
    "--namespace", "proj-a", "--state-dir", sd]);
  drive(sd, { namespace: "proj-a" });
  check(result(sd, "bns1", "proj-a").value ===
      "locals-home-revised-1-orig-noextra-cfg1-plain-draft",
    `M OK: home resume refreshes bound locals with the home edit`);
}

// ---------------------------------------------------------------- N
{
  const sd = stateDirFor("bound-kill");
  submit(sd, "bkill1", "bound-kill");
  drive(sd);
  check(queueStatus(sd, "bkill1") === "held", `N OK: bound kill leg held at the gate`);
  const edit = stateEdit(sd, "bkill1", '{"plan":"kill-revised"}', ["--by", "agent"]);
  check(edit.rc === 2 && edit.parsed?.boundLocals === true, `N OK: bound edit lands while held`);
  cli(["inbox", "resume", "bkill1", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  const driver = cliAsync(
    ["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd], true);
  const saw = await waitFor(
    () => counter(sd).includes("locals-kill-revised-1-orig-noextra-cfg1-plain-draft"),
    60_000, "resumed slow exec observing edited bound locals");
  check(saw, `N OK: resumed exec observed edited bound locals before the kill (counter=${counter(sd).join(",")})`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const show = stateShow(sd, "bkill1");
  check(show.parsed?.boundLocals === true && show.parsed?.state?.plan === "kill-revised" &&
      show.parsed?.edits?.length === 1,
    `N OK: bound state + edit history survive the driver SIGKILL cross-shift`);
  const drv2 = drive(sd);
  const r = result(sd, "bkill1");
  const lines = counter(sd);
  check(drv2.rc === 0 && queueStatus(sd, "bkill1") === "done" &&
      JSON.parse(r.stateJson).plan === "kill-revised" &&
      lines.filter((l) => l === "kill-done").length === 1 &&
      journalEvents(sd, "bkill1").filter((e) => e.event === "state-edited").length === 1,
    `N OK: restart finishes exactly once observing the bound edit (${r.stateJson} counter=${lines.join(",")})`);
}

// ---------------------------------------------------------------- O
{
  const sd = stateDirFor("bound-mock");
  submit(sd, "bmock1", "bound-gate", { adapter: "mock" });
  drive(sd, { adapter: "mock" });
  check(queueStatus(sd, "bmock1") === "held", `O OK: mock bound gate held under --gates hold`);
  const edit = stateEdit(sd, "bmock1", '{"plan":"mock-revised"}');
  check(edit.rc === 2 && edit.parsed?.boundLocals === true, `O OK: mock bound-held state edited`);
  cli(["deliver-gate", "bmock1", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  drive(sd, { adapter: "mock" });
  const r = result(sd, "bmock1");
  // Mock exec is canned (stdout ""), so the bound document
  // itself is the observable: stateJson is JSON.stringify of
  // the bound locals object after the gate, no re-read.
  check(queueStatus(sd, "bmock1") === "done" &&
      JSON.parse(r.stateJson).plan === "mock-revised" &&
      JSON.parse(r.stateJson).note === "orig",
    `O OK: mock resume refreshes bound locals (${r.stateJson})`);
}

// ---------------------------------------------------------------- P
{
  const sd = stateDirFor("bound-replay");
  submit(sd, "brep-src", "bound-gate");
  drive(sd);
  stateEdit(sd, "brep-src", JSON.stringify({ plan: "final", attempts: 2, note: null }),
    ["--by", "eval-probe"]);
  cli(["inbox", "resume", "brep-src", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  drive(sd);
  const srcRes = result(sd, "brep-src");
  check(queueStatus(sd, "brep-src") === "done" &&
      srcRes.value === "locals-final-2-deleted-noextra-cfg1-plain-draft",
    `P OK: recorded bound run observed the edit in locals (${srcRes.value})`);
  const replay = cli(["replay", "brep-src", "--state-dir", sd]);
  const replayJson = (() => { try { return JSON.parse(replay.out); } catch { return null; } })();
  check(replay.rc === 0 && replayJson?.editedKeys?.join(",") === "attempts,note,plan" &&
      replayJson?.stateEdits?.[0]?.applyBeforeTrapOrdinal === 1,
    `P OK: replay enqueue names edited fields + apply point before the gate trap (${replay.out.slice(0, 160)})`);
  drive(sd);
  check(queueStatus(sd, "brep-src-replay") === "held", `P OK: replay parks at the same gate`);
  const replayShow = stateShow(sd, "brep-src-replay");
  check(replayShow.parsed?.boundLocals === true &&
      replayShow.parsed?.state?.plan === "final" &&
      replayShow.parsed?.edits?.length === 1,
    `P OK: replay bound + edited document honored at the gate`);
  cli(["inbox", "resume", "brep-src-replay", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  drive(sd);
  const repRes = result(sd, "brep-src-replay");
  check(queueStatus(sd, "brep-src-replay") === "done" &&
      repRes.value === "locals-final-2-deleted-noextra-cfg1-plain-draft",
    `P OK: replay bound locals refreshed to the recorded edit (${repRes.value})`);
  const diff = cli(["replay", "diff", "brep-src", "brep-src-replay", "--state-dir", sd]);
  const diffJson = (() => { try { return JSON.parse(diff.out); } catch { return null; } })();
  check(diff.rc === 0 && diffJson?.identical === true &&
      diffJson?.stateEdits?.honored === true &&
      diffJson?.stateEdits?.editedKeys?.join(",") === "attempts,note,plan" &&
      diffJson?.stateEdits?.stateMatch === true,
    `P OK: bound replay identical, edited fields named honored (rc ${diff.rc} ${diffJson?.summary})`);
}

// ---------------------------------------------------------------- Q
{
  const sd = stateDirFor("bound-fork");
  submit(sd, "bfork-src", "bound-gate");
  drive(sd);
  stateEdit(sd, "bfork-src", '{"plan":"fork-revised"}');
  const fork = cli(["fork", "bfork-src", "--at-trap", "1", "--as", "bfork1", "--state-dir", sd]);
  check(fork.rc === 0, `Q OK: fork of the held edited bound run enqueued (${fork.rc} ${fork.err.trim().slice(0, 140)})`);
  drive(sd);
  check(queueStatus(sd, "bfork1") === "held", `Q OK: bound fork parks at the same gate`);
  const show = stateShow(sd, "bfork1");
  check(show.parsed?.boundLocals === true && show.parsed?.state?.plan === "fork-revised" &&
      show.parsed?.edits?.length === 1,
    `Q OK: fork inherits binding + edited document + edit history`);
  cli(["inbox", "resume", "bfork1", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  drive(sd);
  check(result(sd, "bfork1").value ===
      "locals-fork-revised-1-orig-noextra-cfg1-plain-draft",
    `Q OK: fork bound locals observe the inherited edit`);
}

console.log(
  FAILURES.length
    ? `FAIL state-edit: ${FAILURES.length}/${checks} checks failed`
    : `PASS state-edit: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
