#!/usr/bin/env bun
/**
 * Versioning patch + continue-as-new + search attributes
 * (backlog slice 19).
 *
 *   A. Fresh run takes the NEW branch; getVersion records
 *      max once; query lists the version-marker.
 *   B. OLD branch proven: a settled pre-patch (legacy)
 *      run replayed against patched code takes the old
 *      branch (marker branch "old", version -1) and
 *      reproduces the recorded exec; forks of a new-branch
 *      run keep the recorded version (seeded marker at
 *      trap 1, inherited marker at trap 0).
 *   C. deprecatePatch: fresh unconditional new; old
 *      lineage that recorded the old marker refuses named.
 *   D. Search attributes: submit --search-attr (string +
 *      typed), in-workflow upsert update/delete, search
 *      finds by exact/typed/list-contains/status, query
 *      shows the map.
 *   E. Continue-as-new chain gen0->gen1->gen2 in one
 *      queue run: deterministic successor ids, provenance
 *      both ways, attributes inherited + overridden,
 *      search finds the whole lineage / final generation.
 *   F. Hostile: bad ids/bounds/attrs, missing successor,
 *      direct-trap garbage, trap-after-CAN, bad successor
 *      input, CLI flag garbage — refused named, nothing
 *      enqueued/written.
 *   G. Cross-shift kill mid-exec after patched+upsert:
 *      marker + attributes survive, search finds the run
 *      before restart, restart finishes exactly once.
 *   H. Mock adapter: patched + upsert host-owned.
 *   I. Continue-as-new rollover (next-slices 2026-12-23
 *      slice 5): run-state document carried to the successor
 *      (getRunState + input, chain gen0->gen1->gen2, spec
 *      runState replace/clear), successor journal bounded
 *      fresh, old run closed named continued-as-new in
 *      status/timeline/query pointing at the successor.
 *   J. Hostile rollover: garbage spec/runState/direct trap,
 *      successor-id collision, generation cap — refused
 *      named, no successor started/adopted.
 *   K. Cross-shift SIGKILL mid-successor after rollover:
 *      exactly one successor, carried state intact, old run
 *      closed named once.
 *   L. Mock adapter: state carry host-owned.
 *
 *   VERSIONING_WORKDIR=<dir> bun tests/test-versioning.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-versioning.ts");
const LEGACY = path.join(ROOT, "tests", "workflows", "workflow-versioning-legacy.ts");
const WORKDIR =
  process.env.VERSIONING_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "versioning-"));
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
  opts: { adapter?: string; workflow?: string; n?: number; extraArgs?: string[] } = {},
): { rc: number; out: string; err: string } {
  return cli([
    "run", opts.workflow ?? WORKFLOW, "--run-id", runId,
    "--adapter", opts.adapter ?? "direct",
    "--input", JSON.stringify({ mode, counterFile: path.join(sd, "counter.txt"), n: opts.n ?? 0 }),
    ...(opts.extraArgs ?? []),
    "--state-dir", sd,
  ]);
}
function drive(sd: string, adapter = "direct"): { rc: number; out: string; err: string } {
  return cli(["queue", "run", "--adapter", adapter, "--state-dir", sd]);
}
function result(sd: string, runId: string): any {
  const res = cli(["result", runId, "--state-dir", sd]);
  try {
    const parsed = JSON.parse(res.out);
    return "errorName" in parsed ? parsed : parsed.value ?? parsed.result ?? parsed;
  } catch {
    return { __raw: res.out, __err: res.err, __rc: res.rc };
  }
}
function runWorkflow(
  sd: string,
  runId: string,
  mode: string,
  opts: { adapter?: string; workflow?: string; n?: number; extraArgs?: string[] } = {},
): any {
  const sub = submit(sd, runId, mode, opts);
  if (sub.rc !== 0) return { __submitRc: sub.rc, __err: sub.err, __out: sub.out };
  const drv = drive(sd, opts.adapter ?? "direct");
  return { ...result(sd, runId), __driveRc: drv.rc, __driveErr: drv.err };
}
function query(sd: string, runId: string): any {
  const r = cli(["query", runId, "--state-dir", sd]);
  return r.rc === 0 ? JSON.parse(r.out) : null;
}
function search(sd: string, args: string[]): any[] {
  const r = cli(["search", ...args, "--json", "--state-dir", sd]);
  if (r.rc !== 0) return [{ __rc: r.rc, __err: r.err }];
  return JSON.parse(r.out).runs;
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
  const sd = stateDirFor("fresh");
  const r = runWorkflow(sd, "new1", "branch");
  check(r.value === "new-branch" && JSON.stringify(counter(sd)) === JSON.stringify(["new-branch"]),
    `A OK: fresh run takes the new branch (${r.value} counter=${counter(sd).join(",")} ${r.__driveErr ?? ""})`);
  const q = query(sd, "new1");
  check(q?.versions?.length === 1 && q.versions[0].changeId === "v2-scoring" &&
      q.versions[0].version === 1 && q.versions[0].branch === "new",
    `A OK: query lists the recorded version-marker (${JSON.stringify(q?.versions)})`);

  const sdV = stateDirFor("version");
  const v = runWorkflow(sdV, "ver1", "version");
  check(v.value === "2/2", `A OK: getVersion fresh = maxSupported, stable on re-call (${v.value})`);
  check(query(sdV, "ver1")?.versions?.length === 1,
    `A OK: one marker for two getVersion calls (${JSON.stringify(query(sdV, "ver1")?.versions)})`);
}

// ---------------------------------------------------------------- B
{
  const sd = stateDirFor("old");
  const legacy = runWorkflow(sd, "legacy1", "branch", { workflow: LEGACY });
  check(legacy.value === "old-branch",
    `B OK: pre-patch legacy run takes the old branch (${legacy.value})`);
  const rep = cli(["replay", "legacy1", "--workflow", WORKFLOW, "--as", "legacy1-replay", "--state-dir", sd]);
  check(rep.rc === 0, `B OK: replay against patched code enqueued (${rep.rc} ${rep.err.trim().slice(0, 160)})`);
  drive(sd);
  const replayed = result(sd, "legacy1-replay");
  check(replayed.value === "old-branch" &&
      JSON.stringify(counter(sd)) === JSON.stringify(["old-branch", "old-branch"]),
    `B OK: replay of pre-patch history takes the OLD branch, recorded exec reproduced (${replayed.value} counter=${counter(sd).join(",")})`);
  const q = query(sd, "legacy1-replay");
  check(q?.versions?.length === 1 && q.versions[0].version === -1 && q.versions[0].branch === "old",
    `B OK: replay marker names old lineage version -1 (${JSON.stringify(q?.versions)})`);

  const sdF = stateDirFor("fork");
  const fresh = runWorkflow(sdF, "fork-src", "branch");
  check(fresh.value === "new-branch", `B OK: fork source took new branch (${fresh.value})`);
  const fork1 = cli(["fork", "fork-src", "--at-trap", "1", "--as", "fork-seeded", "--state-dir", sdF]);
  check(fork1.rc === 0, `B OK: fork at trap 1 enqueued (${fork1.rc} ${fork1.err.trim().slice(0, 160)})`);
  drive(sdF);
  check(result(sdF, "fork-seeded").value === "new-branch" &&
      query(sdF, "fork-seeded")?.versions?.[0]?.branch === "new",
    `B OK: fork past the marker keeps the seeded recorded version (${JSON.stringify(query(sdF, "fork-seeded")?.versions)})`);
  const fork0 = cli(["fork", "fork-src", "--at-trap", "0", "--as", "fork-inherit", "--state-dir", sdF]);
  check(fork0.rc === 0, `B OK: fork at trap 0 enqueued (${fork0.rc} ${fork0.err.trim().slice(0, 160)})`);
  drive(sdF);
  check(result(sdF, "fork-inherit").value === "new-branch" &&
      query(sdF, "fork-inherit")?.versions?.[0]?.branch === "recorded",
    `B OK: fork before the marker inherits the source recorded version (${JSON.stringify(query(sdF, "fork-inherit")?.versions)})`);
}

// ---------------------------------------------------------------- C
{
  const sd = stateDirFor("deprecate");
  const r = runWorkflow(sd, "dep1", "deprecate");
  check(r.value === "deprecated-new" &&
      query(sd, "dep1")?.versions?.[0]?.deprecated === true,
    `C OK: fresh deprecatePatch runs new code unconditionally (${r.value} ${JSON.stringify(query(sd, "dep1")?.versions)})`);

  const sdOld = stateDirFor("deprecate-old");
  runWorkflow(sdOld, "legacy-dep", "old-then-deprecate", { workflow: LEGACY });
  cli(["replay", "legacy-dep", "--workflow", WORKFLOW, "--as", "legacy-dep-replay", "--state-dir", sdOld]);
  drive(sdOld);
  const replayed = result(sdOld, "legacy-dep-replay");
  const note = (replayed.notes ?? []).find((n: string) => n.startsWith("deprecate:")) ?? "";
  check(replayed.value === "old-branch" && /VersionRefusal:.*cannot deprecatePatch/.test(note),
    `C OK: deprecating with a recorded old marker refused named, old branch kept (${replayed.value} ${note.slice(0, 160)})`);
}

// ---------------------------------------------------------------- D
{
  const sd = stateDirFor("search");
  const sub = submit(sd, "search1", "search", {
    extraArgs: ["--search-attr", "team=platform", "--search-attr", "attempt:=1", "--search-attr", 'tags:=["a"]'],
  });
  check(sub.rc === 0 && /search attributes:/.test(sub.out),
    `D OK: submit with search attributes named (${sub.rc} ${sub.out.trim().split("\n").join(" | ").slice(0, 200)})`);
  check(search(sd, ["--attr", "team=platform"]).map((r: any) => r.runId).join() === "search1",
    `D OK: search finds the queued run before drive`);
  drive(sd);
  const r = result(sd, "search1");
  const attrs = JSON.parse(r.value ?? "{}");
  check(attrs.team === "platform" && attrs.attempt === 3 &&
      JSON.stringify(attrs.tags) === JSON.stringify(["a", "b"]) && !("urgent" in attrs),
    `D OK: upsert updated attempt, deleted urgent, kept team/tags (${r.value})`);
  check(search(sd, ["--attr", "attempt:=3"]).length === 1 &&
      search(sd, ["--attr", "attempt:=1"]).length === 0 &&
      search(sd, ["--attr", "attempt=3"]).length === 0,
    `D OK: typed predicate matches number 3, not stale 1, not string "3"`);
  check(search(sd, ["--attr", "tags=b"]).length === 1 &&
      search(sd, ["--attr", "team=platform", "--attr", "attempt:=3", "--status", "done"]).length === 1 &&
      search(sd, ["--attr", "team=platform", "--status", "queued"]).length === 0,
    `D OK: list-contains + AND predicates + status filter find the run`);
  check(query(sd, "search1")?.searchAttributes?.attempt === 3,
    `D OK: query shows current search attributes (${JSON.stringify(query(sd, "search1")?.searchAttributes)})`);
}

// ---------------------------------------------------------------- E
{
  const sd = stateDirFor("can");
  const sub = submit(sd, "can0", "can", { extraArgs: ["--search-attr", "team=platform"] });
  check(sub.rc === 0, `E OK: CAN chain submitted (${sub.rc} ${sub.err.trim().slice(0, 160)})`);
  const drv = drive(sd);
  check(drv.rc === 0, `E OK: one queue run drives the chain (${drv.rc} ${drv.err.trim().slice(0, 160)})`);
  check(result(sd, "can0").value === "continued:can0-can-1:1" &&
      result(sd, "can0-can-1").value === "continued:can0-can-1-can-2:2" &&
      result(sd, "can0-can-1-can-2").value === "final-2",
    `E OK: gen0 -> gen1 -> gen2 final (${result(sd, "can0").value} / ${result(sd, "can0-can-1").value} / ${result(sd, "can0-can-1-can-2").value})`);
  check(JSON.stringify(counter(sd)) === JSON.stringify(["gen-0", "gen-1", "gen-2"]),
    `E OK: each generation ran exactly once (counter=${counter(sd).join(",")})`);
  check(query(sd, "can0")?.continuedAsNew?.successorRunId === "can0-can-1" &&
      query(sd, "can0-can-1-can-2")?.continuedFrom?.generation === 2,
    `E OK: query names the continuation link both ways`);
  check(search(sd, ["--attr", "team=platform"]).length === 3 &&
      search(sd, ["--attr", "generation:=2"]).map((r: any) => r.runId).join() === "can0-can-1-can-2",
    `E OK: attributes inherited across generations, generation override searchable`);
  check(query(sd, "can0-can-1-can-2")?.versions?.length === 0,
    `E OK: successor history is fresh (no inherited markers)`);
}

// ---------------------------------------------------------------- F
{
  const sd = stateDirFor("hostile");
  const r = runWorkflow(sd, "hostile1", "hostile");
  const notes: string[] = r.notes ?? [];
  const expect: [string, RegExp][] = [
    ["bad-change-id", /VersionRefusal:.*invalid/],
    ["bad-bounds-order", /VersionRefusal:.*bounds are invalid/],
    ["bad-bounds-fraction", /VersionRefusal:.*bounds are invalid/],
    ["bad-attr-key", /SearchAttributeRefusal:.*invalid/],
    ["bad-attr-value", /SearchAttributeRefusal:.*not a string/],
    ["empty-upsert", /SearchAttributeRefusal:.*names no key/],
    ["missing-successor", /ContinueAsNewRefusal:.*does not exist/],
    ["direct-garbage-op", /VersionRefusal:.*op must be one of/],
    ["direct-unknown-field", /VersionRefusal:.*unknown field "bogus"/],
    ["direct-missing-bounds", /VersionRefusal:.*must be an integer/],
    ["direct-garbage-attrs", /SearchAttributeRefusal:/],
  ];
  for (const [label, re] of expect) {
    const note = notes.find((n) => n.startsWith(`${label}:`)) ?? "";
    check(re.test(note), `F OK: hostile ${label} refused named (${note.slice(0, 160)})`);
  }
  check(r.value === "hostile-done" &&
      JSON.stringify(counter(sd)) === JSON.stringify(["hostile-done"]) &&
      search(sd, []).length === 1,
    `F OK: hostile refusals enqueued no successor (counter=${counter(sd).join(",")} runs=${search(sd, []).length})`);

  const sdT = stateDirFor("can-then-trap");
  const t = runWorkflow(sdT, "ctt0", "can-then-trap");
  const tNotes: string[] = t.notes ?? [];
  check(/ContinueAsNewRefusal:.*already started successor/.test(
      tNotes.find((n) => n.startsWith("after-can-exec:")) ?? "") &&
      /ContinueAsNewRefusal:/.test(tNotes.find((n) => n.startsWith("second-can:")) ?? "") &&
      !counter(sdT).includes("after-can"),
    `F OK: trap after CAN + second CAN refused named, exec never ran (${tNotes.join(" | ").slice(0, 240)})`);
  check(result(sdT, "ctt0-can-1").value === "final-2" && search(sdT, []).length === 2,
    `F OK: exactly one successor started and finished`);

  const sdB = stateDirFor("can-bad-input");
  const b = runWorkflow(sdB, "cbi0", "can-bad-input");
  const bNote = (b.notes ?? []).find((n: string) => n.startsWith("bad-input-can:")) ?? "";
  check(b.value === "recovered" && /ContinueAsNewRefusal:.*could not start/.test(bNote) &&
      search(sdB, []).length === 1,
    `F OK: bad successor input refused catchable, no successor, run recovered (${b.value} ${bNote.slice(0, 160)})`);

  const sdC = stateDirFor("cli-hostile");
  const garbageAttr = cli(["run", WORKFLOW, "--run-id", "x1", "--adapter", "direct",
    "--input", JSON.stringify({ mode: "branch", counterFile: path.join(sdC, "counter.txt"), n: 0 }),
    "--search-attr", "noequals", "--state-dir", sdC]);
  const dupAttr = cli(["run", WORKFLOW, "--run-id", "x2", "--adapter", "direct",
    "--input", JSON.stringify({ mode: "branch", counterFile: path.join(sdC, "counter.txt"), n: 0 }),
    "--search-attr", "team=a", "--search-attr", "team=b", "--state-dir", sdC]);
  const badSearch = cli(["search", "--status", "bogus", "--state-dir", sdC]);
  const badLimit = cli(["search", "--limit", "0", "--state-dir", sdC]);
  const unknownFlag = cli(["search", "--bogus", "1", "--state-dir", sdC]);
  check(garbageAttr.rc === 1 && /search-attr/.test(garbageAttr.err) &&
      dupAttr.rc === 1 && /given twice/.test(dupAttr.err) &&
      badSearch.rc === 1 && /search refused/.test(badSearch.err) &&
      badLimit.rc === 1 && unknownFlag.rc === 1 &&
      search(sdC, []).length === 0,
    `F OK: CLI garbage attr/dup/status/limit/flag refused named, nothing submitted`);
}

// ---------------------------------------------------------------- G
{
  const sd = stateDirFor("kill");
  const sub = submit(sd, "kill1", "kill");
  check(sub.rc === 0, `G OK: kill leg submitted (${sub.rc} ${sub.err.trim().slice(0, 160)})`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--state-dir", sd], true);
  const saw = await waitFor(
    () => JSON.stringify(counter(sd)) === JSON.stringify(["kill-new", "kill-slow"]),
    60_000,
    "patched + upsert done, slow exec in flight",
  );
  check(saw, `G OK: marker + upsert landed before the kill (counter=${counter(sd).join(",")})`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  check(search(sd, ["--attr", "phase=before-kill"]).map((r: any) => r.runId).join() === "kill1" &&
      query(sd, "kill1")?.versions?.[0]?.branch === "new",
    `G OK: search + marker survive the kill cross-shift`);
  const drv2 = drive(sd);
  const r = result(sd, "kill1");
  const lines = counter(sd);
  const count = (label: string) => lines.filter((l) => l === label).length;
  check(drv2.rc === 0 && r.value === "new-branch" &&
      count("kill-new") === 1 && count("kill-after") === 1 && count("kill-slow") >= 1,
    `G OK: restart finishes exactly once, branch unchanged (${r.value} counter=${lines.join(",")})`);
  check(query(sd, "kill1")?.versions?.length === 1,
    `G OK: version-marker exactly once across the kill`);
}

// ---------------------------------------------------------------- H
{
  const sd = stateDirFor("mock");
  const r = runWorkflow(sd, "mock1", "mock-pure", { adapter: "mock" });
  check(r.value === 'new:{"team":"mock"}',
    `H OK: mock patched + upsert host-owned (${r.value} ${r.__driveErr ?? ""})`);
  check(search(sd, ["--attr", "team=mock"]).length === 1,
    `H OK: mock run searchable by upserted attribute`);
}

// ---------------------------------------------------------------- I
function journalEvents(sd: string, runId: string): any[] {
  const p = path.join(sd, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}
{
  const sd = stateDirFor("can-state");
  const r = runWorkflow(sd, "cs0", "can-state");
  check(r.value === "continued:cs0-can-1:1",
    `I OK: gen0 continued, result points at successor (${r.value} ${r.__driveErr ?? ""})`);
  check(result(sd, "cs0-can-1").value ===
      'gen1:{"plan":"draft","attempts":1,"nested":{"tags":["a","b"]}}:cs0-can-1-can-2',
    `I OK: successor getRunState observes carried document (${result(sd, "cs0-can-1").value})`);
  check(result(sd, "cs0-can-1-can-2").value ===
      'gen2:{"plan":"draft","attempts":2,"nested":{"tags":["a","b"]}}',
    `I OK: gen2 carries gen1's bumped document (${result(sd, "cs0-can-1-can-2").value})`);
  const q0 = query(sd, "cs0");
  const q2 = query(sd, "cs0-can-1-can-2");
  check(q0?.continuedAsNew?.successorRunId === "cs0-can-1" &&
      JSON.stringify(q0?.continuedAsNew?.carriedStateKeys) ===
        JSON.stringify(["attempts", "nested", "plan"]) &&
      q2?.continuedFrom?.runId === "cs0-can-1" &&
      q2?.runState?.attempts === 2,
    `I OK: query names link + carried keys both ways (${JSON.stringify(q0?.continuedAsNew)} runState=${JSON.stringify(q2?.runState)})`);
  const j0 = journalEvents(sd, "cs0");
  const j2 = journalEvents(sd, "cs0-can-1-can-2");
  check(j2.length < j0.length &&
      !j2.some((e) => e.event === "state-set") &&
      j0.filter((e) => e.event === "continued-as-new").length === 1,
    `I OK: successor journal bounded fresh (${j2.length} events vs predecessor ${j0.length}, no replayed state-set, link journaled once)`);
  const st0 = cli(["status", "cs0", "--state-dir", sd]);
  check(st0.rc === 0 && /status: continued-as-new/.test(st0.out) &&
      /continued as a fresh run cs0-can-1/.test(st0.out) &&
      /not plain done/.test(st0.out),
    `I OK: old run closed named continued-as-new, points at successor (${st0.out.split("\n")[0]})`);
  const st1 = cli(["status", "cs0-can-1", "--state-dir", sd]);
  check(/fresh-history successor cs0 continued as \(generation 1\), carrying that run's state document \(attempts, nested, plan\)/.test(st1.out),
    `I OK: successor status names predecessor + carried keys`);
  const tl0 = cli(["timeline", "cs0", "--state-dir", sd]);
  const tl1 = cli(["timeline", "cs0-can-1", "--state-dir", sd]);
  check(/continued as a fresh run cs0-can-1 \(generation 1\).*carrying its state document/.test(tl0.out) &&
      /status: continued-as-new/.test(tl0.out) &&
      /Continued from: cs0 \(generation 1\) — fresh history, carrying its state document/.test(tl1.out),
    `I OK: timeline names the chain both ways in plain words`);

  const sdO = stateDirFor("can-state-override");
  runWorkflow(sdO, "cso0", "can-state-override");
  check(result(sdO, "cso0-can-1").value === 'successor-state:{"plan":"replaced"}',
    `I OK: spec.runState replaces the carried document (${result(sdO, "cso0-can-1").value})`);
  const sdC = stateDirFor("can-state-clear");
  runWorkflow(sdC, "csc0", "can-state-clear");
  check(result(sdC, "csc0-can-1").value === "successor-state:{}" &&
      query(sdC, "csc0")?.continuedAsNew?.carriedStateKeys?.length === 0,
    `I OK: spec.runState {} starts successor empty (${result(sdC, "csc0-can-1").value})`);
}

// ---------------------------------------------------------------- J
{
  const sd = stateDirFor("can-state-hostile");
  const r = runWorkflow(sd, "csh0", "can-state-hostile");
  const notes: string[] = r.notes ?? [];
  const expect: [string, RegExp][] = [
    ["garbage-spec-field", /ContinueAsNewRefusal:.*unknown field "bogus"/],
    ["garbage-runstate-array", /ContinueAsNewRefusal:.*state object/],
    ["garbage-runstate-secret", /ContinueAsNewRefusal:.*names a secret/],
    ["direct-garbage-runstate", /ContinueAsNewRefusal:.*JSON object/],
    ["direct-unknown-field-can", /ContinueAsNewRefusal:.*unknown field "bogus"/],
  ];
  for (const [label, re] of expect) {
    const note = notes.find((n) => n.startsWith(`${label}:`)) ?? "";
    check(re.test(note), `J OK: hostile ${label} refused named (${note.slice(0, 160)})`);
  }
  check(r.value === "can-state-hostile-done" && search(sd, []).length === 1 &&
      query(sd, "csh0")?.runState?.plan === "keep",
    `J OK: garbage rollovers started no successor, state untouched (runs=${search(sd, []).length})`);

  // Successor-id collision: an ordinary run already owns the
  // deterministic successor id — CAN must refuse to adopt it.
  const sdX = stateDirFor("can-collision");
  const squat = submit(sdX, "col0-can-1", "branch");
  check(squat.rc === 0, `J OK: collision squatter submitted (${squat.rc})`);
  const col = runWorkflow(sdX, "col0", "can", { n: 0 });
  check(search(sdX, []).length === 2 &&
      result(sdX, "col0-can-1").value === "new-branch" &&
      query(sdX, "col0")?.continuedAsNew === null,
    `J OK: successor-id collision not adopted, no link journaled (col0=${JSON.stringify(col).slice(0, 160)})`);

  // Generation cap: a lineage already at generation 100
  // refuses the next rollover named (chain-loop protection).
  const sdG = stateDirFor("can-cap");
  const subG = submit(sdG, "cap0", "can", { n: 0 });
  check(subG.rc === 0, `J OK: cap leg submitted (${subG.rc})`);
  const qPath = path.join(sdG, "queue.json");
  const queue = JSON.parse(fs.readFileSync(qPath, "utf8"));
  const entries = Array.isArray(queue) ? queue : queue.entries;
  const entry = entries.find((e: any) => e.runId === "cap0");
  entry.continuedFrom = { runId: "cap-parent", trapId: "t0", generation: 100 };
  fs.writeFileSync(qPath, JSON.stringify(queue));
  drive(sdG);
  check(search(sdG, []).length === 1 && query(sdG, "cap0")?.continuedAsNew === null,
    `J OK: generation cap refuses rollover, no successor (runs=${search(sdG, []).length})`);
}

// ---------------------------------------------------------------- K
{
  const sd = stateDirFor("can-kill");
  const sub = submit(sd, "ck0", "can-kill");
  check(sub.rc === 0, `K OK: rollover kill leg submitted (${sub.rc})`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--state-dir", sd], true);
  const saw = await waitFor(
    () => counter(sd).includes("can-kill-slow"),
    60_000,
    "successor slow exec in flight after rollover",
  );
  check(saw, `K OK: successor driving before the kill (counter=${counter(sd).join(",")})`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  check(search(sd, []).map((r: any) => r.runId).sort().join() === "ck0,ck0-can-1" &&
      journalEvents(sd, "ck0").filter((e) => e.event === "continued-as-new").length === 1,
    `K OK: exactly one successor, old run closed named once across the kill`);
  const st0 = cli(["status", "ck0", "--state-dir", sd]);
  check(/status: continued-as-new/.test(st0.out),
    `K OK: old run status continued-as-new after kill, before restart`);
  const drv2 = drive(sd);
  const lines = counter(sd);
  const count = (label: string) => lines.filter((l) => l === label).length;
  check(drv2.rc === 0 &&
      result(sd, "ck0-can-1").value === 'gen1:{"plan":"survive-kill","attempts":7}' &&
      count("can-kill-gen-0") === 1 && count("can-kill-final") === 1 &&
      search(sd, []).length === 2,
    `K OK: restart finishes the one successor, carried state intact (${result(sd, "ck0-can-1").value} counter=${lines.join(",")})`);
}

// ---------------------------------------------------------------- L
{
  const sd = stateDirFor("mock-can-state");
  const r = runWorkflow(sd, "mcs0", "mock-can-state", { adapter: "mock" });
  check(r.value === "continued:mcs0-can-1:1" &&
      result(sd, "mcs0-can-1").value === 'mock-gen1:{"plan":"mock-carried","attempts":3}',
    `L OK: mock state carry host-owned (${r.value} / ${result(sd, "mcs0-can-1").value} ${r.__driveErr ?? ""})`);
}

console.log(
  FAILURES.length
    ? `FAIL versioning: ${FAILURES.length}/${checks} checks failed`
    : `PASS versioning: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
