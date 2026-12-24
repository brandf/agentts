#!/usr/bin/env bun
/**
 * Dynamic fanout / Send (next-slices slice 7).
 *
 * `fanout(items, branchFn | "./child.ts", { partialFailure,
 * maxParallel, maxBranches, name, id })` in src/agentts.ts
 * (all 3 copies): branch count/inputs from runtime data,
 * branches as parallel legs / child runs, results in input
 * order, fail-fast vs collect-errors ("continue" alias)
 * partial-failure policy, empty = [], caps + named FanoutRefusal
 * validation before anything spawns, host-owned marker trap
 * journaling fanout-* (query aggregates branch journals),
 * namespace inheritance for child branches.
 *
 *   U. Unit (fake `all` + fake `trap` recording markers):
 *      collect order/ids/policy normalization + marker sequence,
 *      fail-fast naming + sibling/later never run, empty,
 *      workflow-form run traps, id derivation/duplicates,
 *      mutation isolation, undefined return, hostile battery —
 *      every refusal named FanoutRefusal, fn never called, no
 *      marker, no wave.
 *   A. Collect e2e: plan from exec output (runtime data), 4
 *      child branches at maxParallel 2, one fails, outcomes in
 *      input order, counter exactly once each, forks two waves
 *      of two, query fanouts begin/branch/done + timeline.
 *   B. Send e2e: child-workflow form collect + fail-fast values.
 *   C. Fail-fast e2e: bad throws named, sibling cancelled in
 *      the join, later wave never forks, counter only bad,
 *      query fanouts name the failed branch.
 *   D. Continue alias + empty + nested e2e.
 *   E. Hostile e2e: helper + direct-trap refusals named,
 *      counter only the clean recovery branch, fanout journal
 *      only the clean fanout.
 *   F. Namespace: child branches storePut at home, invisible
 *      cross-namespace; child run query home vs cross.
 *   G. Cross-shift kill: driver SIGKILLed mid-fanout (middle
 *      child sleeping), restart completes each branch exactly
 *      once, no duplicate branch effects.
 *   H. Mock: exec branches + send form host-owned markers.
 *   I. Non-literal workflow path refused at extraction named.
 *   J. True parallel: rendezvous branches (each waits for all
 *      wave marks) pass only if branches overlap; one throws
 *      after the rendezvous, collect keeps the rest.
 *   K. Bound + hostile cap: maxParallel 2 pair rendezvous,
 *      wave 2 starts after wave 1 ends; garbage
 *      AGENTTS_BRANCH_WORKERS refused named nothing spawned;
 *      cap 1 sequential fallback still exact.
 *
 *   FANOUT_WORKDIR=<dir> bun tests/test-fanout.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-fanout.ts");
const NONLITERAL = path.join(ROOT, "tests", "workflows", "workflow-fanout-nonliteral.ts");
const WORKDIR =
  process.env.FANOUT_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "fanout-"));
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

// ---------------------------------------------------------------- U. unit
const waves: { size: number; failFast: boolean }[] = [];
(globalThis as any).all = (thunks: (() => unknown)[], failFast?: boolean) => {
  waves.push({ size: thunks.length, failFast: !!failFast });
  if (failFast) {
    const values: unknown[] = [];
    for (const t of thunks) values.push(t());
    return values;
  }
  const outcomes: unknown[] = [];
  for (const t of thunks) {
    try {
      outcomes.push({ ok: true, value: t() });
    } catch (e) {
      const rec = (typeof e === "object" && e !== null ? e : {}) as {
        name?: unknown;
        message?: unknown;
      };
      outcomes.push({
        ok: false,
        error:
          e instanceof Error
            ? { name: e.name, message: e.message }
            : typeof rec.message === "string"
              ? { name: rec.name, message: rec.message }
              : e,
      });
    }
  }
  return outcomes;
};
const markers: any[] = [];
const runTraps: any[] = [];
(globalThis as any).trap = (type: string, arg: any) => {
  const { __agenttsSite, ...clean } = arg ?? {};
  if (type === "fanout") {
    markers.push(clean);
    return { ok: true, op: clean.op, fanout: clean.fanout };
  }
  if (type === "run") {
    runTraps.push(clean);
    if (clean.input?.fail === true) {
      const e = new Error(`child ${clean.input.id} exploded`);
      e.name = "ChildError";
      throw e;
    }
    return { id: clean.input.id, doubled: clean.input.n * 2 };
  }
  throw new Error(`unexpected trap ${type}`);
};
const { fanout } = await import("../src/agentts");

{
  waves.length = 0;
  markers.length = 0;
  const outcomes = fanout(
    [
      { id: "a", n: 1 },
      { id: "b", n: 2 },
      { id: "c", n: 3 },
    ],
    (item, ctx) => {
      if (item.id === "b") throw new Error("b exploded");
      return `${ctx.id}#${ctx.index}/${ctx.count}=${item.n * 2}`;
    },
    { name: "unit-panel", maxParallel: 2, partialFailure: "continue" },
  );
  check(
    JSON.stringify(outcomes.map((o: any) => (o.ok ? `${o.id} ok ${o.value}` : `${o.id} FAILED ${o.error.message}`))) ===
      JSON.stringify(["a ok a#0/3=2", "b FAILED b exploded", "c ok c#2/3=6"]) &&
      JSON.stringify(waves) === JSON.stringify([{ size: 2, failFast: false }, { size: 1, failFast: false }]),
    `U OK: collect-errors (continue alias) in input order, waves of 2, failure is an outcome`,
  );
  check(
    markers[0]?.op === "begin" &&
      markers[0]?.fanout === "unit-panel" &&
      markers[0]?.count === 3 &&
      markers[0]?.policy === "collect-errors" &&
      JSON.stringify(markers[0]?.branchIds) === JSON.stringify(["a", "b", "c"]) &&
      markers.filter((m) => m.op === "branch-ok").length === 2 &&
      markers.filter((m) => m.op === "branch-failed" && m.branchId === "b").length === 1 &&
      markers[markers.length - 1]?.op === "done" &&
      markers[markers.length - 1]?.succeeded === 2 &&
      markers[markers.length - 1]?.failed === 1,
    `U OK: markers begin(count/policy/ids)/branch-ok/branch-failed/done(2/1), continue normalized to collect-errors`,
  );
}
{
  waves.length = 0;
  markers.length = 0;
  const ran: string[] = [];
  let caught: any = null;
  try {
    fanout(
      [{ id: "bad" }, { id: "sibling" }, { id: "later" }],
      (item) => {
        ran.push(item.id);
        if (item.id === "bad") {
          const e = new Error("bad exploded");
          e.name = "JudgeError";
          throw e;
        }
        return item.id;
      },
      { name: "ff", maxParallel: 2, partialFailure: "fail-fast" },
    );
  } catch (e) {
    caught = e;
  }
  check(
    caught instanceof Error &&
      caught.name === "JudgeError" &&
      caught.message === 'fanout "ff" branch "bad" failed: bad exploded' &&
      JSON.stringify(ran) === JSON.stringify(["bad"]) &&
      JSON.stringify(waves) === JSON.stringify([{ size: 2, failFast: true }]) &&
      markers.some((m) => m.op === "branch-failed" && m.branchId === "bad") &&
      markers[markers.length - 1]?.op === "failed",
    `U OK: fail-fast throws first failure named with error name; sibling + later wave never run; failed marker last`,
  );
  markers.length = 0;
  waves.length = 0;
  const empty = fanout([], () => "never");
  const emptyFf = fanout([], "./child.ts", { partialFailure: "fail-fast" });
  check(
    empty.length === 0 &&
      emptyFf.length === 0 &&
      waves.length === 0 &&
      markers.filter((m) => m.op === "begin" && m.count === 0).length === 2 &&
      markers.filter((m) => m.op === "done" && m.succeeded === 0 && m.failed === 0).length === 2,
    `U OK: empty fanout is [] in both forms, no wave, begin/done count 0 journaled`,
  );
}
{
  markers.length = 0;
  runTraps.length = 0;
  const outcomes = fanout(
    [
      { id: "x", n: 5 },
      { id: "y", n: 6, fail: true },
    ],
    "./child.ts",
    { name: "send-unit" },
  );
  check(
    outcomes.length === 2 &&
      (outcomes[0] as any).ok === true &&
      (outcomes[0] as any).value.doubled === 10 &&
      (outcomes[1] as any).ok === false &&
      (outcomes[1] as any).error.name === "ChildError" &&
      runTraps.length === 2 &&
      runTraps.every((t) => t.workflow === "./child.ts") &&
      runTraps[0].input.id === "x",
    `U OK: child-workflow form dispatches one run trap per item, item is the child input`,
  );
  // Id derivation: index fallback, numeric id, options.id, mutation isolation.
  const byIndex = fanout(["p", "q"], (item) => item);
  const byIdFn = fanout([{ n: 1 }, { n: 2 }], (item) => item.n, {
    id: (item, i) => `task-${i}-${item.n}`,
  });
  const mutated = fanout([{ id: "m", cfg: { v: 1 } }], (item) => {
    item.cfg.v = 99;
    return item.cfg.v;
  });
  const undef = fanout([{ id: "u" }], () => undefined as never);
  check(
    byIndex.map((o: any) => o.id).join(",") === "0,1" &&
      byIdFn.map((o: any) => o.id).join(",") === "task-0-1,task-1-2" &&
      (mutated[0] as any).item.cfg.v === 1 &&
      (mutated[0] as any).value === 99 &&
      undef.length === 1 &&
      !(undef[0] as any).ok &&
      JSON.stringify((undef[0] as any).error).includes("result"),
    `U OK: id fallback index / options.id, item mutation isolated, undefined return is a named branch failure`,
  );
}
{
  let fnCalls = 0;
  const boom = () => {
    fnCalls++;
    return "ran";
  };
  const circular: any = { id: "circ" };
  circular.self = circular;
  const cases: [string, () => unknown][] = [
    ["non-array", () => fanout("nope" as never, boom)],
    ["null items", () => fanout(null as never, boom)],
    ["over maxBranches", () => fanout([1, 2, 3], boom, { maxBranches: 2 })],
    ["over hard cap", () => fanout(Array.from({ length: 257 }, (_, i) => i), boom)],
    ["bad policy", () => fanout([1], boom, { partialFailure: "shrug" as never })],
    ["unknown option", () => fanout([1], boom, { partialFailur: "fail-fast" } as never)],
    ["bad name", () => fanout([1], boom, { name: "bad name" })],
    ["maxParallel 0", () => fanout([1], boom, { maxParallel: 0 })],
    ["maxParallel 1.5", () => fanout([1], boom, { maxParallel: 1.5 })],
    ["maxBranches 0", () => fanout([1], boom, { maxBranches: 0 })],
    ["maxBranches 257", () => fanout([1], boom, { maxBranches: 257 })],
    ["duplicate ids", () => fanout([{ id: "d" }, { id: "d" }], boom)],
    ["duplicate id fn", () => fanout([1, 2], boom, { id: () => "same" })],
    ["bad id", () => fanout([{ id: "bad id!" }], boom)],
    ["id fn throws", () => fanout([1], boom, { id: () => { throw new Error("id boom"); } })],
    ["id not function", () => fanout([1], boom, { id: "x" as never })],
    ["branch not fn", () => fanout([1], 42 as never)],
    ["empty workflow", () => fanout([1], "")],
    ["undefined item", () => fanout([undefined] as never, boom)],
    ["function item", () => fanout([() => 1] as never, boom)],
    ["circular item", () => fanout([circular], boom)],
    ["oversize items", () => fanout(["x".repeat(1_100_000)], boom)],
    ["options null", () => fanout([1], boom, null as never)],
    ["options array", () => fanout([1], boom, [] as never)],
  ];
  markers.length = 0;
  waves.length = 0;
  for (const [name, fn] of cases) {
    let caught: any = null;
    try {
      fn();
    } catch (e) {
      caught = e;
    }
    check(
      caught instanceof Error &&
        caught.name === "FanoutRefusal" &&
        caught.message.startsWith("fanout refused:") &&
        caught.message.includes("nothing spawned"),
      `U OK: hostile ${name} refused named FanoutRefusal (${String(caught?.message ?? caught).slice(0, 100)})`,
    );
  }
  check(
    fnCalls === 0 && markers.length === 0 && waves.length === 0,
    `U OK: no hostile case called the branch, journaled a marker, or started a wave`,
  );
}

// ---------------------------------------------------------------- e2e helpers
function cli(args: string[], extraEnv: Record<string, string> = {}): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9", ...extraEnv },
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
  opts: { adapter?: string; namespace?: string; items?: unknown; workflow?: string; extraInput?: Record<string, unknown> } = {},
): { rc: number; out: string; err: string } {
  return cli([
    "run", opts.workflow ?? WORKFLOW, "--run-id", runId,
    "--adapter", opts.adapter ?? "direct",
    "--gates", "hold",
    "--input", JSON.stringify({
      mode,
      counterFile: path.join(sd, "counter.txt"),
      ...(opts.items !== undefined ? { items: opts.items } : {}),
      ...(opts.extraInput ?? {}),
    }),
    ...(opts.namespace ? ["--namespace", opts.namespace] : []),
    "--state-dir", sd,
  ]);
}
function drive(sd: string, opts: { adapter?: string; namespace?: string; env?: Record<string, string> } = {}) {
  return cli([
    "queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    ...(opts.namespace ? ["--namespace", opts.namespace] : []),
    "--state-dir", sd,
  ], opts.env);
}
function result(sd: string, runId: string, namespace?: string): any {
  const r = cli(["result", runId, ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return { __raw: r.out, __err: r.err, __rc: r.rc }; }
}
function query(sd: string, runId: string, namespace?: string): any {
  const r = cli(["query", runId, ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return null; }
}
function queueStatus(sd: string, runId: string): string | undefined {
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  const entries = (Array.isArray(q) ? q : q.entries).filter((e: any) => e.runId === runId);
  return entries[entries.length - 1]?.status;
}
function journalEvents(sd: string, runId: string): any[] {
  // Journal files are prefixFor(runId) — runIds with "/" flatten;
  // the parent ids used here are flat, branch/child journals are
  // reached through query aggregation instead.
  const p = path.join(sd, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean)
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
function runMode(
  sd: string,
  runId: string,
  mode: string,
  opts: { adapter?: string; namespace?: string; items?: unknown; env?: Record<string, string> } = {},
): { result: any; err: string } {
  const s = submit(sd, runId, mode, opts);
  let d = drive(sd, opts);
  // Branch workers are async: under load one drive pass can return
  // before branches land. Re-drive until the run is terminal.
  for (let i = 0; i < 20; i++) {
    const st = queueStatus(sd, runId);
    if (st === "done" || st === "failed") break;
    d = drive(sd, opts);
  }
  return { result: result(sd, runId, opts.namespace), err: `${s.err} ${d.err}`.trim() };
}

// ---------------------------------------------------------------- A. collect
{
  const sd = stateDirFor("collect");
  const r = runMode(sd, "fanout-a1", "collect");
  check(
    queueStatus(sd, "fanout-a1") === "done" &&
      r.result?.value === "collect:4" &&
      r.result?.lines?.[0] === "a#0 ok child-a=2" &&
      r.result?.lines?.[1] === "b#1 ok child-b=4" &&
      String(r.result?.lines?.[2]).startsWith("c#2 FAILED child run ") &&
      String(r.result?.lines?.[2]).includes("failed: child c exploded") &&
      r.result?.lines?.[3] === "d#3 ok child-d=8",
    `A OK: runtime plan -> 4 child branches, collect-errors outcomes in input order (${r.err.slice(0, 200)})`,
  );
  const forks = journalEvents(sd, "fanout-a1").filter((e) => e.event === "fork");
  check(
    JSON.stringify([...counter(sd).slice(0, 2)].sort()) === JSON.stringify(["child-a", "child-b"]) &&
      JSON.stringify([...counter(sd).slice(2)].sort()) === JSON.stringify(["child-c", "child-d"]) &&
      forks.length === 2 &&
      forks.every((f) => (f.childRuns ?? []).length === 2 && f.failFast === false),
    `A OK: each branch ran exactly once (concurrent within wave, wave order kept); journal forks are two waves of two`,
  );
  const q = query(sd, "fanout-a1");
  const fan = (q?.fanouts ?? []).filter((f: any) => f.fanout === "collect-panel");
  check(
    q?.status === "done" &&
      fan[0]?.op === "begin" &&
      fan[0]?.count === 4 &&
      fan[0]?.policy === "collect-errors" &&
      JSON.stringify(fan[0]?.branchIds) === JSON.stringify(["a", "b", "c", "d"]) &&
      fan.filter((f: any) => f.op === "branch-ok").length === 3 &&
      fan.filter((f: any) => f.op === "branch-failed" && f.branchId === "c").length === 1 &&
      fan[fan.length - 1]?.op === "done" &&
      fan[fan.length - 1]?.succeeded === 3 &&
      fan[fan.length - 1]?.failed === 1,
    `A OK: query fanouts aggregate begin/branch-ok x3/branch-failed c/done 3-1 (${JSON.stringify(fan.map((f: any) => f.op))})`,
  );
  const tl = cli(["timeline", "fanout-a1", "--state-dir", sd]);
  check(
    tl.rc === 0 && tl.out.includes("fanned out into 4 parallel branches"),
    `A OK: timeline names the fanout in plain words`,
  );
}

// ---------------------------------------------------------------- B. send
{
  const sd = stateDirFor("send");
  const items = [
    { id: "s1", n: 10 },
    { id: "s2", n: 20, fail: true },
    { id: "s3", n: 30 },
  ];
  const r = runMode(sd, "fanout-b1", "send", { items });
  check(
    queueStatus(sd, "fanout-b1") === "done" &&
      r.result?.lines?.[0] === "s1#0 ok child-s1=20" &&
      String(r.result?.lines?.[1]).startsWith("s2#1 FAILED child run ") &&
      String(r.result?.lines?.[1]).includes("failed: child s2 exploded") &&
      r.result?.lines?.[2] === "s3#2 ok child-s3=60" &&
      JSON.stringify([...counter(sd).slice(0, 2)].sort()) === JSON.stringify(["child-s1", "child-s2"]) &&
      counter(sd)[2] === "child-s3",
    `B OK: send form one child run per item, collect-errors, input order (${r.err.slice(0, 200)})`,
  );
  const q = query(sd, "fanout-b1");
  const fan = (q?.fanouts ?? []).filter((f: any) => f.fanout === "send-panel");
  check(
    fan[0]?.op === "begin" && fan[0]?.count === 3 &&
      fan.filter((f: any) => f.op === "branch-failed" && f.branchId === "s2").length === 1 &&
      fan[fan.length - 1]?.op === "done",
    `B OK: query names the send fanout + failed branch s2`,
  );
  const sd2 = stateDirFor("send-values");
  const r2 = runMode(sd2, "fanout-b2", "send-values", {
    items: [
      { id: "v1", n: 1 },
      { id: "v2", n: 2 },
      { id: "v3", n: 3 },
    ],
  });
  check(
    JSON.stringify(r2.result?.lines) ===
      JSON.stringify(["v1#0 = child-v1=2", "v2#1 = child-v2=4", "v3#2 = child-v3=6"]),
    `B OK: send fail-fast success returns bare branch results in input order`,
  );
}

// ---------------------------------------------------------------- C. fail-fast
{
  const sd = stateDirFor("failfast");
  const r = runMode(sd, "fanout-c1", "failfast", {
    items: [
      { id: "bad", n: 1, fail: true },
      { id: "sibling", n: 2 },
      { id: "later1", n: 3 },
      { id: "later2", n: 4 },
    ],
  });
  const forks = journalEvents(sd, "fanout-c1").filter((e) => e.event === "fork");
  const joins = journalEvents(sd, "fanout-c1").filter((e) => e.event === "join");
  check(
    queueStatus(sd, "fanout-c1") === "done" &&
      r.result?.caught === 'Error: fanout "failfast-panel" branch "bad" failed: bad variant exploded' &&
      JSON.stringify(counter(sd)) === JSON.stringify(["bad"]) &&
      forks.length === 1 &&
      joins.length === 1 &&
      joins[0].failedBranch === 0 &&
      JSON.stringify(joins[0].cancelled) === JSON.stringify([1]),
    `C OK: fail-fast throws named; sibling cancelled, later wave never forks, only bad ran (${r.result?.caught})`,
  );
  const q = query(sd, "fanout-c1");
  const fan = (q?.fanouts ?? []).filter((f: any) => f.fanout === "failfast-panel");
  check(
    fan[0]?.op === "begin" && fan[0]?.policy === "fail-fast" && fan[0]?.count === 4 &&
      fan.some((f: any) => f.op === "branch-failed" && f.branchId === "bad") &&
      fan[fan.length - 1]?.op === "failed",
    `C OK: query fanouts name fail-fast policy, failed branch bad, terminal failed`,
  );
}

// ---------------------------------------------------------------- D. continue/empty/nested
{
  const sd = stateDirFor("continue");
  const r = runMode(sd, "fanout-d1", "continue", {
    items: [
      { id: "k1", n: 1 },
      { id: "k2", n: 2, fail: true },
      { id: "k3", n: 3 },
    ],
  });
  const q = query(sd, "fanout-d1");
  const fan = (q?.fanouts ?? []).filter((f: any) => f.fanout === "continue-panel");
  check(
    JSON.stringify(r.result?.lines) ===
      JSON.stringify(["k1 ok k1", "k2 FAILED k2 exploded", "k3 ok k3"]) &&
      JSON.stringify([...counter(sd)].sort()) === JSON.stringify(["k1", "k2", "k3"]) &&
      fan[0]?.policy === "collect-errors",
    `D OK: continue policy collects errors, journaled normalized collect-errors`,
  );
  const sd2 = stateDirFor("empty");
  const r2 = runMode(sd2, "fanout-d2", "empty");
  const q2 = query(sd2, "fanout-d2");
  check(
    r2.result?.value === "empty-done" &&
      JSON.stringify(r2.result?.lines) === JSON.stringify(["fn:0", "send:0"]) &&
      counter(sd2).length === 0 &&
      journalEvents(sd2, "fanout-d2").filter((e) => e.event === "fork").length === 0 &&
      (q2?.fanouts ?? []).filter((f: any) => f.op === "begin" && f.count === 0).length === 2 &&
      (q2?.fanouts ?? []).filter((f: any) => f.op === "done").length === 2,
    `D OK: empty fanout is [] both forms, nothing spawned, begin/done count 0 in query`,
  );
  const sd3 = stateDirFor("nested");
  const r3 = runMode(sd3, "fanout-d3", "nested", {
    items: [
      { id: "a", n: 1 },
      { id: "b", n: 2 },
    ],
  });
  check(
    JSON.stringify(r3.result?.lines) === JSON.stringify(["a ok a/x+a/y", "b ok b/x+b/y"]) &&
      JSON.stringify(counter(sd3)) === JSON.stringify(["a/x", "a/y", "b/x", "b/y"]),
    `D OK: nested fanout completes, leaf branches exactly once`,
  );
}

// ---------------------------------------------------------------- E. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "fanout-e1", "hostile", {
    items: [
      { id: "h1", n: 1 },
      { id: "h2", n: 2 },
      { id: "h3", n: 3 },
    ],
  });
  const notes: string[] = r.result?.notes ?? [];
  const noteFor = (label: string) => notes.find((n) => n.startsWith(`${label}:`)) ?? "";
  const helperLabels = [
    "non-array", "null-items", "over-max-branches", "over-hard-cap",
    "bad-policy", "unknown-option", "bad-name", "max-parallel-0",
    "max-branches-0", "max-branches-257", "duplicate-ids",
    "duplicate-id-fn", "bad-id", "id-fn-throws", "branch-not-fn",
    "empty-workflow", "undefined-item", "function-item",
    "circular-item", "oversize-items", "options-null",
  ];
  check(
    helperLabels.every((l) => noteFor(l).startsWith(`${l}:FanoutRefusal:fanout refused:`) && noteFor(l).includes("nothing spawned")),
    `E OK: ${helperLabels.length} hostile helper cases refused named FanoutRefusal nothing spawned (${notes.length} notes)`,
  );
  const directLabels = [
    "direct-bad-op", "direct-dup-branch-ids", "direct-count-mismatch",
    "direct-bad-policy", "direct-over-cap", "direct-bad-index",
    "direct-done-counts", "direct-unknown-field",
  ];
  check(
    directLabels.every((l) => noteFor(l).startsWith(`${l}:FanoutRefusal:`)),
    `E OK: direct-trap marker garbage refused named FanoutRefusal by the host`,
  );
  const q = query(sd, "fanout-e1");
  const fan = q?.fanouts ?? [];
  check(
    r.result?.value === "hostile-done:1:clean" &&
      JSON.stringify(counter(sd)) === JSON.stringify(["clean"]) &&
      fan.length === 3 &&
      fan.every((f: any) => f.fanout === "clean-panel"),
    `E OK: nothing hostile spawned — counter only clean, fanout journal only the clean fanout (${JSON.stringify(fan.map((f: any) => f.op))})`,
  );
}

// ---------------------------------------------------------------- F. namespace
{
  const sd = stateDirFor("namespace");
  check(cli(["namespace", "add", "proj-a", "--state-dir", sd]).rc === 0, `F OK: namespace proj-a added`);
  check(cli(["namespace", "add", "proj-b", "--state-dir", sd]).rc === 0, `F OK: namespace proj-b added`);
  const r = runMode(sd, "fanout-f1", "namespace", { namespace: "proj-a" });
  check(
    queueStatus(sd, "fanout-f1") === "done" &&
      JSON.stringify(r.result?.lines) === JSON.stringify(["ns-a ok 2", "ns-b ok 4"]),
    `F OK: namespace fanout branches done (${r.err.slice(0, 200)})`,
  );
  const storeGet = (key: string, ns?: string) =>
    cli(["store", "get", key, ...(ns ? ["--namespace", ns] : []), "--state-dir", sd]);
  const homeA = storeGet("fanout/ns-a", "proj-a");
  const crossA = storeGet("fanout/ns-a", "proj-b");
  const defaultA = storeGet("fanout/ns-a");
  check(
    homeA.rc === 0 && homeA.out.includes('"branch": "ns-a"') &&
      crossA.rc === 1 && defaultA.rc === 1,
    `F OK: child branch storePut landed in parent namespace proj-a only (cross/default see nothing)`,
  );
  // Child run ids from the parent journal's run-child events
  // (branch journals carry them; the parent fork names branches).
  const q = query(sd, "fanout-f1", "proj-a");
  const fan = (q?.fanouts ?? []).filter((f: any) => f.fanout === "namespace-panel");
  check(
    q?.namespace === "proj-a" &&
      fan.filter((f: any) => f.op === "branch-ok").length === 2 &&
      query(sd, "fanout-f1", "proj-b") === null,
    `F OK: query at home lists branch outcomes; cross-namespace query answers like unknown`,
  );
}

// ---------------------------------------------------------------- G. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "fanout-g1", "kill").rc === 0, `G OK: kill fanout submitted`);
  const driver = cliAsync(
    ["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd], true);
  // Overlap + deterministic kill point: fast and last branch-ok
  // RECORDED in their branch journals while slow is held on its
  // release file BEFORE its append effect. The old sleep-after-
  // append shape raced both ways under load (daily tier-1
  // 2026-12-23c): the 60s overlap wait expired before any branch
  // appended, and an earlier kill landed after slow's append
  // but before its journal record, duplicating child-slow on
  // restart (at-least-once for an unrecorded effect). Held
  // before the effect, slow cannot append until released.
  const branchOkRecorded = (branchId: string): boolean => {
    const dir = path.join(sd, "journals");
    if (!fs.existsSync(dir)) return false;
    return fs.readdirSync(dir).some((f) => {
      try {
        return fs.readFileSync(path.join(dir, f), "utf8")
          .includes(`"event":"fanout-branch-ok"`) &&
          fs.readFileSync(path.join(dir, f), "utf8")
            .includes(`"branchId":"${branchId}"`);
      } catch { return false; }
    });
  };
  const saw = await waitFor(
    () => !counter(sd).includes("child-slow") &&
      branchOkRecorded("fast") && branchOkRecorded("last"),
    300_000, "fast+last recorded done while slow branch held on release file");
  check(saw, `G OK: branches overlap — fast+last done while slow still held (counter=${counter(sd).join(",")})`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const before = counter(sd);
  // Release the held branch: the restart replays slow into its
  // append, which must land exactly once.
  fs.writeFileSync(path.join(sd, "counter.txt-release"), "release\n");
  const drv2 = drive(sd);
  const r = result(sd, "fanout-g1");
  check(
    drv2.rc === 0 &&
      queueStatus(sd, "fanout-g1") === "done" &&
      r.value === "kill:3" &&
      JSON.stringify(r.lines) ===
        JSON.stringify(["fast ok 2", "slow ok 4", "last ok 6"]) &&
      JSON.stringify([...counter(sd)].sort()) ===
        JSON.stringify(["child-fast", "child-last", "child-slow"]),
    `G OK: restart completes fanout exactly once per branch, no duplicate effects (before=${before.join(",")} after=${counter(sd).join(",")})`,
  );
  const q = query(sd, "fanout-g1");
  const fan = (q?.fanouts ?? []).filter((f: any) => f.fanout === "kill-panel");
  check(
    fan.filter((f: any) => f.op === "begin").length === 1 &&
      fan.filter((f: any) => f.op === "branch-ok").length === 3 &&
      fan.filter((f: any) => f.op === "done" && f.succeeded === 3).length === 1,
    `G OK: fanout journal survives kill — one begin, three branch-ok, one done (${JSON.stringify(fan.map((f: any) => f.op))})`,
  );
}

// ---------------------------------------------------------------- H. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "fanout-h1", "mock", {
    adapter: "mock",
    items: [
      { id: "m1", n: 3 },
      { id: "m2", n: 4 },
    ],
  });
  const q = query(sd, "fanout-h1");
  check(
    queueStatus(sd, "fanout-h1") === "done" &&
      r.result?.value === "mock:2+2" &&
      JSON.stringify(r.result?.lines) ===
        JSON.stringify([
          "m1 ok m1:0/2:exit0",
          "m2 ok m2:1/2:exit0",
          "send m1 = 6",
          "send m2 = 8",
        ]) &&
      (q?.fanouts ?? []).filter((f: any) => f.op === "begin").length === 2 &&
      (q?.fanouts ?? []).filter((f: any) => f.op === "branch-ok").length === 4,
    `H OK: mock fanout exec branches + send form, markers host-owned (${r.err.slice(0, 200)})`,
  );
}

// ---------------------------------------------------------------- I. non-literal
{
  const sd = stateDirFor("nonliteral");
  const s = submit(sd, "fanout-i1", "unused", {
    workflow: NONLITERAL,
    extraInput: { workflow: "./workflow-fanout-child.ts" },
  });
  const d = drive(sd);
  const combined = `${s.out} ${s.err} ${d.out} ${d.err}`;
  check(
    (s.rc !== 0 || d.rc !== 0 || queueStatus(sd, "fanout-i1") === "failed") &&
      combined.includes("fanout workflow must be a string literal") &&
      counter(sd).length === 0,
    `I OK: non-literal fanout workflow refused named at extraction, nothing spawned (submit rc ${s.rc}, drive rc ${d.rc})`,
  );
}

// ---------------------------------------------------------------- J. true parallel
{
  const sd = stateDirFor("parallel");
  const t0 = Date.now();
  const r = runMode(sd, "fanout-j1", "parallel", {
    items: [
      { id: "p1", n: 1 },
      { id: "p2", n: 2 },
      { id: "p3", n: 3 },
      { id: "p4", n: 4, fail: true },
    ],
  });
  check(
    queueStatus(sd, "fanout-j1") === "done" &&
      r.result?.value === "parallel:4" &&
      JSON.stringify(r.result?.lines) ===
        JSON.stringify([
          "p1 ok p1",
          "p2 ok p2",
          "p3 ok p3",
          "p4 FAILED p4 exploded after rendezvous",
        ]) &&
      JSON.stringify([...counter(sd)].sort()) ===
        JSON.stringify(["p1", "p2", "p3", "p4"]),
    `J OK: rendezvous branches overlapped (sequential driver times out), hostile branch failure collected, input order kept (${Date.now() - t0}ms, ${r.err.slice(0, 200)})`,
  );
  const q = query(sd, "fanout-j1");
  const fan = (q?.fanouts ?? []).filter((f: any) => f.fanout === "parallel-panel");
  check(
    fan[0]?.op === "begin" && fan[0]?.maxParallel === 4 &&
      fan.filter((f: any) => f.op === "branch-ok").length === 3 &&
      fan.filter((f: any) => f.op === "branch-failed" && f.branchId === "p4").length === 1 &&
      fan[fan.length - 1]?.op === "done" &&
      fan[fan.length - 1]?.succeeded === 3 &&
      fan[fan.length - 1]?.failed === 1,
    `J OK: query fanouts record the parallel wave maxParallel 4, branch outcomes, done 3-1`,
  );
}

// ---------------------------------------------------------------- K. bound + cap
{
  const sd = stateDirFor("parallel-bound");
  const r = runMode(sd, "fanout-k1", "parallel-bound", {
    items: [
      { id: "w1", n: 1 },
      { id: "w2", n: 2 },
      { id: "w3", n: 3 },
      { id: "w4", n: 4 },
    ],
  });
  const c = counter(sd);
  const wave1 = ["start-w1", "start-w2", "end-w1", "end-w2"];
  check(
    queueStatus(sd, "fanout-k1") === "done" &&
      r.result?.value === "parallel-bound:4" &&
      JSON.stringify([...c.slice(0, 4)].sort()) === JSON.stringify([...wave1].sort()) &&
      c.slice(0, 2).every((x) => x.startsWith("start-")) &&
      JSON.stringify([...c.slice(4)].sort()) ===
        JSON.stringify(["end-w3", "end-w4", "start-w3", "start-w4"]),
    `K OK: maxParallel 2 bound — pair rendezvous overlapped, wave 2 started only after wave 1 ended (counter=${c.join(",")})`,
  );
  // Hostile cap: garbage AGENTTS_BRANCH_WORKERS refuses named
  // before any branch spawns.
  const sd2 = stateDirFor("cap-hostile");
  const s2 = submit(sd2, "fanout-k2", "collect");
  const d2 = drive(sd2, { env: { AGENTTS_BRANCH_WORKERS: "garbage" } });
  check(
    s2.rc === 0 &&
      queueStatus(sd2, "fanout-k2") === "failed" &&
      counter(sd2).length === 0 &&
      `${d2.out} ${d2.err} ${JSON.stringify(result(sd2, "fanout-k2"))}`.includes("AGENTTS_BRANCH_WORKERS"),
    `K OK: garbage branch-worker cap refused named, nothing spawned (drive rc ${d2.rc})`,
  );
  // Cap 1: sequential in-process fallback, exact order.
  const sd3 = stateDirFor("cap-one");
  const r3 = runMode(sd3, "fanout-k3", "collect", {
    env: { AGENTTS_BRANCH_WORKERS: "1" },
  });
  check(
    queueStatus(sd3, "fanout-k3") === "done" &&
      r3.result?.value === "collect:4" &&
      JSON.stringify(counter(sd3)) ===
        JSON.stringify(["child-a", "child-b", "child-c", "child-d"]),
    `K OK: AGENTTS_BRANCH_WORKERS=1 sequential fallback exact input order`,
  );
}

console.log(
  FAILURES.length
    ? `FAIL fanout: ${FAILURES.length}/${checks} checks failed`
    : `PASS fanout: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
