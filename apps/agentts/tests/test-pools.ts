#!/usr/bin/env bun
/**
 * Concurrency pools + rate limits (next-slices Dec 22, slice 1).
 *
 * `agentts pool add <name> --limit N [--rate N --per DUR]
 * [--workflow PATH]`, `agentts run <wf> --pool NAME`: at most
 * N active (running+held) runs per pool, at most --rate first
 * starts per --per window. A --workflow-bound pool is joined
 * automatically by that workflow type's submits. Excess runs
 * queue FIFO named (poolWait on the entry, pool-wait in the
 * journal, queue list/query name it); a start past the rate
 * cap is refused named and stays queued.
 *
 *   A. Limit 2, type-bound: 3 gate runs auto-join, drive holds
 *      2, the 3rd queues pool-full FIFO position 3 named
 *      everywhere; answering a gate admits it; all settle in
 *      FIFO order.
 *   B. Rate cap: limit 10, rate 2/1h — 2 start, the 3rd start
 *      is refused named rate-limited with retryAt, queued not
 *      failed; the window passing (persisted starts aged)
 *      admits it cross-process.
 *   C. Explicit pool, binding mismatch, disable pauses starts
 *      named + refuses submits, remove refuses while live,
 *      removed pool refuses submits named.
 *   D. Hostile: garbage name/limit/rate/window, dup name, dup
 *      workflow binding, missing workflow, dup/missing flags
 *      — refused named, nothing written/enqueued. Corrupt
 *      store: list/submit refuse named, a queued pooled run
 *      waits pool-store-corrupt, restoring the store admits.
 *   E. Namespace: pools are per-namespace; a type binding in
 *      one project neither caps nor is visible in another.
 *   F. Cross-shift SIGKILL: driver killed mid-exec in a
 *      rate-1 pool — restart finishes exactly once, the start
 *      is not recounted, and the next run's start is refused
 *      rate-limited from the persisted window.
 *   G. Mock leg + --wait naming a pool-queued run (exit 2).
 *
 * Every leg drives through fresh CLI processes over a state
 * dir, so cross-shift is by construction.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-pools.ts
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
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-pools.ts");
const OTHER_WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-timeline.ts");
const WORKDIR =
  process.env.POOLS_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "pools-"));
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
function counter(sd: string): string[] {
  const p = path.join(sd, "counter.txt");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
}
function queueEntries(sd: string): any[] {
  if (!fs.existsSync(path.join(sd, "queue.json"))) return [];
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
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
function pools(sd: string): any[] {
  const p = path.join(sd, "pools.json");
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")).pools : [];
}
async function waitFor(fn: () => boolean, ms: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (fn()) return true;
    await sleep(200);
  }
  return fn();
}
function submit(
  sd: string, runId: string, mode: string,
  opts: { extra?: string[]; ns?: string; adapter?: string; workflow?: string } = {},
) {
  return cli([
    "run", opts.workflow ?? WORKFLOW, "--run-id", runId,
    "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    "--input", JSON.stringify({ mode, counterFile: path.join(sd, "counter.txt"), label: runId }),
    ...(opts.ns ? ["--namespace", opts.ns] : []),
    ...(opts.extra ?? []),
    "--state-dir", sd,
  ]);
}
function drive(sd: string, opts: { ns?: string; adapter?: string } = {}) {
  return cli([
    "queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    ...(opts.ns ? ["--namespace", opts.ns] : []),
    "--state-dir", sd,
  ]);
}
function query(sd: string, runId: string, ns?: string): any {
  const r = cli(["query", runId, ...(ns ? ["--namespace", ns] : []), "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return null; }
}

// ---------------------------------------------------------------- A
{
  const sd = stateDirFor("a-limit");
  const add = cli(["pool", "add", "reviewers", "--limit", "2", "--workflow", WORKFLOW, "--state-dir", sd]);
  check(add.rc === 0 && add.out.includes('pool "reviewers": limit 2') && add.out.includes("bound to workflow"),
    `A OK: type-bound pool created named (${add.out.trim()})`);
  for (const id of ["pool-a1", "pool-a2", "pool-a3"]) {
    const r = submit(sd, id, "gate");
    check(r.rc === 0 && r.out.includes("pool: reviewers") && latestEntry(sd, id).pool === "reviewers",
      `A OK: ${id} auto-joined the type-bound pool at submit`);
  }
  const drv = drive(sd);
  check(latestEntry(sd, "pool-a1").status === "held" && latestEntry(sd, "pool-a2").status === "held",
    `A OK: first 2 runs active (held at gates, occupying slots)`);
  const e3 = latestEntry(sd, "pool-a3");
  check(e3.status === "queued" && e3.poolWait?.reason === "pool-full" && e3.poolWait?.position === 3 &&
    String(e3.poolWait?.detail).includes('pool "reviewers" full: limit 2'),
    `A OK: 3rd run queues FIFO named pool-full position 3 (${e3.poolWait?.detail})`);
  check(drv.err.includes("pool-a3 queued") && counter(sd).length === 0,
    `A OK: drive names the queued run; nothing executed past the gates`);
  const list = cli(["queue", "list", "--state-dir", sd]);
  check(list.out.includes("pool=reviewers") && list.out.includes("pool-full") === false && list.out.includes('pool "reviewers" full'),
    `A OK: queue list names pool + wait detail`);
  const q3 = query(sd, "pool-a3");
  check(q3?.pool === "reviewers" && q3?.poolWait?.reason === "pool-full",
    `A OK: query carries pool + poolWait`);
  check(journalEvents(sd, "pool-a3").some((e) => e.event === "pool-wait" && e.reason === "pool-full"),
    `A OK: journal carries the pool-wait event`);
  const sig = cli(["signal", "pool-a1", "proceed", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  check(sig.rc === 0, `A OK: gate answer delivered (rc=${sig.rc} ${sig.err.trim()})`);
  drive(sd);
  check(latestEntry(sd, "pool-a1").status === "done" && latestEntry(sd, "pool-a3").status === "held" &&
    !latestEntry(sd, "pool-a3").poolWait,
    `A OK: freed slot admits the queued 3rd run (poolWait cleared)`);
  check(!!latestEntry(sd, "pool-a3").poolAdmittedAt && query(sd, "pool-a3")?.poolAdmittedAt,
    `A OK: admission recorded durably on the entry (poolAdmittedAt, query-visible)`);
  for (const id of ["pool-a2", "pool-a3"]) {
    cli(["signal", id, "proceed", JSON.stringify({ answer: "approve" }), "--state-dir", sd]);
  }
  drive(sd);
  check(["pool-a1", "pool-a2", "pool-a3"].every((id) => latestEntry(sd, id).status === "done") &&
    counter(sd).join(",") === "pool-a1,pool-a2,pool-a3",
    `A OK: all settle, execution order FIFO (${counter(sd).join(",")})`);
  const poolList = cli(["pool", "list", "--state-dir", sd]);
  check(poolList.out.includes("enabled reviewers: limit=2") && poolList.out.includes("starts=3"),
    `A OK: pool list names limit + starts (${poolList.out.trim()})`);
}

// ---------------------------------------------------------------- B
{
  const sd = stateDirFor("b-rate");
  const add = cli(["pool", "add", "capped", "--limit", "10", "--rate", "2", "--per", "1h",
    "--workflow", WORKFLOW, "--state-dir", sd]);
  check(add.rc === 0 && add.out.includes("rate 2 start(s) per 3600000ms"),
    `B OK: rate-capped pool created named`);
  for (const id of ["pool-b1", "pool-b2", "pool-b3"]) submit(sd, id, "exec");
  const drv = drive(sd);
  check(latestEntry(sd, "pool-b1").status === "done" && latestEntry(sd, "pool-b2").status === "done" &&
    counter(sd).length === 2,
    `B OK: first 2 starts admitted under the rate cap`);
  const e3 = latestEntry(sd, "pool-b3");
  check(e3.status === "queued" && e3.poolWait?.reason === "rate-limited" &&
    String(e3.poolWait?.detail).includes("rate limit refused start") && !!e3.poolWait?.retryAt,
    `B OK: 3rd start refused named rate-limited with retryAt, queued not failed (${e3.poolWait?.detail})`);
  check(drv.err.includes("rate limit refused start") &&
    pools(sd)[0]?.lastRefusal?.runId === "pool-b3",
    `B OK: refusal named on stderr + recorded as pool lastRefusal`);
  // Age the persisted starts past the window (the cross-shift
  // fact a later process reads) and drive again.
  const store = JSON.parse(fs.readFileSync(path.join(sd, "pools.json"), "utf8"));
  for (const st of store.pools[0].starts) st.at = new Date(Date.now() - 2 * 3600_000).toISOString();
  fs.writeFileSync(path.join(sd, "pools.json"), JSON.stringify(store, null, 2));
  drive(sd);
  check(latestEntry(sd, "pool-b3").status === "done" && counter(sd).length === 3 &&
    pools(sd)[0].startCount === 3 && !pools(sd)[0].lastRefusal,
    `B OK: window passed — queued run admitted, refusal cleared`);
}

// ---------------------------------------------------------------- C
{
  const sd = stateDirFor("c-explicit");
  cli(["pool", "add", "lane", "--limit", "1", "--state-dir", sd]);
  const r1 = submit(sd, "pool-c1", "exec", { extra: ["--pool", "lane"] });
  check(r1.rc === 0 && r1.out.includes("pool: lane") && latestEntry(sd, "pool-c1").pool === "lane",
    `C OK: explicit --pool joins an unbound pool`);
  cli(["pool", "add", "bound", "--limit", "1", "--workflow", OTHER_WORKFLOW, "--state-dir", sd]);
  const mismatch = submit(sd, "pool-c-bad", "exec", { extra: ["--pool", "bound"] });
  check(mismatch.rc !== 0 && (mismatch.err + mismatch.out).includes("bound to workflow") &&
    !latestEntry(sd, "pool-c-bad"),
    `C OK: explicit pool bound to another workflow refused named, nothing enqueued`);
  const dis = cli(["pool", "disable", "lane", "--state-dir", sd]);
  check(dis.rc === 0 && dis.out.includes('"lane" disabled'), `C OK: pool disabled named`);
  const drv = drive(sd);
  const e1 = latestEntry(sd, "pool-c1");
  check(e1.status === "queued" && e1.poolWait?.reason === "pool-disabled" && counter(sd).length === 0,
    `C OK: disabled pool pauses the queued start named (${e1.poolWait?.detail})`);
  const refused = submit(sd, "pool-c2", "exec", { extra: ["--pool", "lane"] });
  check(refused.rc !== 0 && (refused.err + refused.out).includes("is disabled") &&
    !latestEntry(sd, "pool-c2"),
    `C OK: submit into a disabled pool refused named, nothing enqueued`);
  const rmLive = cli(["pool", "remove", "lane", "--state-dir", sd]);
  check(rmLive.rc !== 0 && (rmLive.err + rmLive.out).includes("still holds 1 live run(s)"),
    `C OK: remove with a live run refused named with counts`);
  cli(["pool", "enable", "lane", "--state-dir", sd]);
  drive(sd);
  check(latestEntry(sd, "pool-c1").status === "done" && counter(sd).length === 1,
    `C OK: re-enable admits the waiting run`);
  const rm = cli(["pool", "remove", "lane", "--state-dir", sd]);
  check(rm.rc === 0 && rm.out.includes('"lane" removed'), `C OK: settled pool removes named`);
  const gone = submit(sd, "pool-c3", "exec", { extra: ["--pool", "lane"] });
  check(gone.rc !== 0 && (gone.err + gone.out).includes('no pool "lane"') && !latestEntry(sd, "pool-c3"),
    `C OK: submit to a removed pool refused named, nothing enqueued`);
}

// ---------------------------------------------------------------- D
{
  const sd = stateDirFor("d-hostile");
  cli(["pool", "add", "good", "--limit", "1", "--workflow", WORKFLOW, "--state-dir", sd]);
  const cases: [string, string[]][] = [
    ["garbage name", ["pool", "add", "bad name!", "--limit", "1"]],
    ["newline name", ["pool", "add", "x\npool: forged", "--limit", "1"]],
    ["limit zero", ["pool", "add", "z", "--limit", "0"]],
    ["limit over max", ["pool", "add", "z", "--limit", "65"]],
    ["limit garbage", ["pool", "add", "z", "--limit", "two"]],
    ["missing limit", ["pool", "add", "z"]],
    ["rate without per", ["pool", "add", "z", "--limit", "1", "--rate", "2"]],
    ["per garbage", ["pool", "add", "z", "--limit", "1", "--rate", "2", "--per", "soon"]],
    ["dup name", ["pool", "add", "good", "--limit", "1"]],
    ["dup workflow binding", ["pool", "add", "other", "--limit", "1", "--workflow", WORKFLOW]],
    ["missing workflow", ["pool", "add", "z", "--limit", "1", "--workflow", path.join(sd, "nope.ts")]],
    ["dup limit flag", ["pool", "add", "z", "--limit", "1", "--limit", "2"]],
    ["unknown subcommand", ["pool", "frobnicate"]],
  ];
  for (const [name, args] of cases) {
    const r = cli([...args, "--state-dir", sd]);
    check(r.rc !== 0 && (r.err + r.out).includes("pool refused") && pools(sd).length === 1,
      `D OK: ${name} refused named, store unchanged`);
  }
  const runCases: [string, string[]][] = [
    ["dup --pool flag", ["--pool", "good", "--pool", "good"]],
    ["missing --pool value", ["--pool"]],
    ["garbage --pool name", ["--pool", "bad name!"]],
  ];
  for (const [name, extra] of runCases) {
    const r = submit(sd, "pool-d-bad", "exec", { extra });
    check(r.rc !== 0 && (r.err + r.out).includes("pool refused") && !latestEntry(sd, "pool-d-bad"),
      `D OK: run ${name} refused named, nothing enqueued`);
  }
  // Corrupt store: fail closed everywhere, queued run waits.
  submit(sd, "pool-d1", "exec");
  const goodStore = fs.readFileSync(path.join(sd, "pools.json"), "utf8");
  fs.writeFileSync(path.join(sd, "pools.json"), "{corrupt");
  const list = cli(["pool", "list", "--state-dir", sd]);
  check(list.rc !== 0 && (list.err + list.out).includes("pool store") &&
    (list.err + list.out).includes("corrupt"),
    `D OK: corrupt store refuses pool list named`);
  const sub = submit(sd, "pool-d2", "exec");
  check(sub.rc !== 0 && (sub.err + sub.out).includes("corrupt") && !latestEntry(sd, "pool-d2"),
    `D OK: corrupt store refuses submit named (type binding cannot be checked)`);
  drive(sd);
  const e1 = latestEntry(sd, "pool-d1");
  check(e1.status === "queued" && e1.poolWait?.reason === "pool-store-corrupt" && counter(sd).length === 0,
    `D OK: queued pooled run waits pool-store-corrupt, not failed, not started`);
  fs.writeFileSync(path.join(sd, "pools.json"), goodStore);
  drive(sd);
  check(latestEntry(sd, "pool-d1").status === "done" && counter(sd).length === 1,
    `D OK: restored store admits the waiting run`);
}

// ---------------------------------------------------------------- E
{
  const sd = stateDirFor("e-namespace");
  cli(["namespace", "add", "proj", "--state-dir", sd]);
  const add = cli(["pool", "add", "projpool", "--limit", "1", "--workflow", WORKFLOW,
    "--namespace", "proj", "--state-dir", sd]);
  check(add.rc === 0, `E OK: pool created in namespace proj`);
  const def = submit(sd, "pool-e-default", "exec");
  check(def.rc === 0 && !def.out.includes("pool:") && !latestEntry(sd, "pool-e-default").pool,
    `E OK: default-namespace submit of the same workflow is not capped by proj's pool`);
  const inProj = submit(sd, "pool-e-proj", "exec", { ns: "proj" });
  check(inProj.rc === 0 && inProj.out.includes("pool: projpool"),
    `E OK: proj submit auto-joins proj's type-bound pool`);
  const listDef = cli(["pool", "list", "--state-dir", sd]);
  const listProj = cli(["pool", "list", "--namespace", "proj", "--state-dir", sd]);
  check(listDef.out.includes("no pools") && listProj.out.includes("projpool"),
    `E OK: pool list is namespace-scoped`);
  const rmCross = cli(["pool", "remove", "projpool", "--state-dir", sd]);
  check(rmCross.rc !== 0 && (rmCross.err + rmCross.out).includes('no pool "projpool"'),
    `E OK: cross-namespace pool remove refused like unknown`);
  drive(sd, { ns: "proj" });
  check(latestEntry(sd, "pool-e-proj").status === "done" &&
    latestEntry(sd, "pool-e-default").status === "queued",
    `E OK: proj drive completes its pooled run, default work untouched`);
}

// ---------------------------------------------------------------- F
{
  const sd = stateDirFor("f-kill");
  cli(["pool", "add", "slowpool", "--limit", "1", "--rate", "1", "--per", "1h",
    "--workflow", WORKFLOW, "--state-dir", sd]);
  submit(sd, "pool-f-slow", "slow");
  submit(sd, "pool-f-next", "exec");
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(() => counter(sd).includes("pool-f-slow"), 60_000);
  check(saw, `F OK: slow exec in flight before kill (counter=${counter(sd).join(",")})`);
  check(pools(sd)[0].starts.length === 1 && pools(sd)[0].startCount === 1,
    `F OK: first start recorded durably before the drive`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const drv2 = drive(sd);
  check(latestEntry(sd, "pool-f-slow").status === "done" &&
    counter(sd).filter((c) => c === "done").length === 1,
    `F OK: restart finishes the killed run exactly once (counter=${counter(sd).join(",")})`);
  check(pools(sd)[0].startCount === 1,
    `F OK: resume did not recount the start (startCount=${pools(sd)[0].startCount})`);
  const next = latestEntry(sd, "pool-f-next");
  check(next.status === "queued" && next.poolWait?.reason === "rate-limited",
    `F OK: persisted rate window refuses the next start named after the kill (${next.poolWait?.detail})`);
  void drv2;
}

// ---------------------------------------------------------------- G
{
  const sd = stateDirFor("g-mock-wait");
  cli(["pool", "add", "mockpool", "--limit", "1", "--state-dir", sd]);
  const sub = submit(sd, "pool-g-mock", "mock-pure", { adapter: "mock", extra: ["--pool", "mockpool"] });
  check(sub.rc === 0 && sub.out.includes("pool: mockpool"), `G OK: mock run joins pool at submit`);
  drive(sd, { adapter: "mock" });
  check(latestEntry(sd, "pool-g-mock").status === "done" && pools(sd)[0].startCount === 1,
    `G OK: mock leg completes, start recorded`);
  // --wait on a pool-queued run names the wait, exit 2.
  cli(["pool", "add", "waitpool", "--limit", "1", "--workflow", WORKFLOW, "--state-dir", sd]);
  submit(sd, "pool-g-gate", "gate");
  drive(sd);
  check(latestEntry(sd, "pool-g-gate").status === "held", `G OK: gate run holds the only slot`);
  const waited = cli(["run", WORKFLOW, "--run-id", "pool-g-wait", "--adapter", "direct",
    "--gates", "hold", "--wait",
    "--input", JSON.stringify({ mode: "exec", counterFile: path.join(sd, "counter.txt"), label: "pool-g-wait" }),
    "--state-dir", sd]);
  check(waited.rc === 2 && waited.out.includes("POOL QUEUED pool-g-wait") &&
    waited.out.includes("pool-full") === false && waited.out.includes('pool "waitpool" full'),
    `G OK: --wait names the pool queueing, exit 2 (${waited.out.trim().split("\n").join(" | ")})`);
}

console.log(
  FAILURES.length
    ? `FAIL pools: ${FAILURES.length}/${checks} checks failed`
    : `PASS pools: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
