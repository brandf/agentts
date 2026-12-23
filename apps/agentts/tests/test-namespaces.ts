#!/usr/bin/env bun
/**
 * Namespaces per-project isolation (backlog slice 20).
 *
 *   A. Registry: add/list/dup/default/garbage, unregistered
 *      namespace refuses named, remove empty ok / held /
 *      default / unknown refused, $AGENTTS_NAMESPACE ambient.
 *   B. No cross-see / cross-cancel: a proj-a run is invisible
 *      to default + proj-b (query/result/status/runs/queue
 *      list/search/inbox/subscribe/budget/profile/watchdog/
 *      deliveries) and untouchable (cancel/inbox cancel/
 *      deliver-gate/signal/fork/replay/queue keep refused,
 *      queue run elsewhere does not drive it); its own
 *      namespace drives + reads it.
 *   C. Gate + signal + inbox isolation: held decisions list
 *      only in their namespace; cross-namespace answer
 *      refused, own answer resumes.
 *   D. Concurrency groups + idempotency keys are
 *      per-namespace; a cross-namespace runId collision
 *      refuses generic (no status/namespace named).
 *   E. Artifacts + environments per namespace: same name,
 *      two records; cross get/exec refused named; secret
 *      host vars stripped from other children.
 *   F. Automations / schedules / assets per namespace:
 *      same name coexists, only the owning namespace's
 *      check/drive fires it, triggered runs land in it.
 *   G. Inheritance: detached child, continue-as-new
 *      successor, fork all stay in the parent namespace.
 *   H. From-chat approval is per-namespace.
 *   I. Hostile: garbage/dup/missing --namespace, corrupt
 *      registry fails closed, remove-held named counts.
 *   J. Cross-shift kill mid-exec in proj-a: invisible to
 *      proj-b before restart, restart in proj-a finishes
 *      exactly once.
 *   K. Mock adapter leg in a namespace.
 *
 *   NAMESPACES_WORKDIR=<dir> bun tests/test-namespaces.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-namespaces.ts");
const WORKDIR =
  process.env.NAMESPACES_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "namespaces-"));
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

function cli(
  args: string[],
  env: Record<string, string> = {},
): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9", ...env },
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
function nsArgs(ns?: string): string[] {
  return ns ? ["--namespace", ns] : [];
}
function addNs(sd: string, name: string): { rc: number; out: string; err: string } {
  return cli(["namespace", "add", name, "--state-dir", sd]);
}
function submit(
  sd: string,
  runId: string,
  mode: string,
  opts: { ns?: string; label?: string; n?: number; adapter?: string; extraArgs?: string[] } = {},
): { rc: number; out: string; err: string } {
  return cli([
    "run", WORKFLOW, "--run-id", runId,
    "--adapter", opts.adapter ?? "direct",
    "--input", JSON.stringify({
      mode,
      counterFile: path.join(sd, "counter.txt"),
      label: opts.label ?? runId,
      n: opts.n ?? 0,
    }),
    ...(opts.extraArgs ?? []),
    ...nsArgs(opts.ns),
    "--state-dir", sd,
  ]);
}
function drive(sd: string, ns?: string): { rc: number; out: string; err: string } {
  return cli(["queue", "run", "--adapter", "direct", ...nsArgs(ns), "--state-dir", sd]);
}
function result(sd: string, runId: string, ns?: string): any {
  const res = cli(["result", runId, ...nsArgs(ns), "--state-dir", sd]);
  try {
    const parsed = JSON.parse(res.out);
    return "errorName" in parsed ? parsed : parsed.value ?? parsed.result ?? parsed;
  } catch {
    return { __raw: res.out, __err: res.err, __rc: res.rc };
  }
}
function query(sd: string, runId: string, ns?: string): any {
  const r = cli(["query", runId, ...nsArgs(ns), "--state-dir", sd]);
  return r.rc === 0 ? JSON.parse(r.out) : null;
}
function queueEntries(sd: string): any[] {
  const p = path.join(sd, "queue.json");
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : [];
}
function latestEntry(sd: string, runId: string): any {
  const all = queueEntries(sd).filter((e) => e.runId === runId);
  return all[all.length - 1];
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
  const sd = stateDirFor("registry");
  const add = cli(["namespace", "add", "proj-a", "--description", "Project A", "--state-dir", sd]);
  check(add.rc === 0 && add.out.includes('"proj-a"'), `A OK: namespace add (${add.rc} ${add.err.trim().slice(0, 120)})`);
  check(addNs(sd, "proj-b").rc === 0, `A OK: second namespace added`);
  const list = cli(["namespace", "list", "--json", "--state-dir", sd]);
  const names = list.rc === 0 ? JSON.parse(list.out).namespaces.map((n: any) => n.name) : [];
  check(JSON.stringify(names) === JSON.stringify(["default", "proj-a", "proj-b"]),
    `A OK: list shows default first + registered (${names.join(",")})`);
  const dup = addNs(sd, "proj-a");
  const dflt = addNs(sd, "default");
  const garbage = addNs(sd, "9bad/name");
  check(dup.rc === 1 && /already exists/.test(dup.err) &&
      dflt.rc === 1 && /implicit/.test(dflt.err) &&
      garbage.rc === 1 && /namespace refused/.test(garbage.err),
    `A OK: duplicate/default/garbage add refused named`);
  const unreg = submit(sd, "ghost1", "exec", { ns: "nope" });
  const unregQ = cli(["query", "ghost1", "--namespace", "nope", "--state-dir", sd]);
  check(unreg.rc === 1 && /no namespace "nope"/.test(unreg.err) && unregQ.rc === 1 &&
      queueEntries(sd).length === 0,
    `A OK: unregistered namespace refuses named, nothing submitted (${unreg.err.trim().slice(0, 140)})`);
  // Ambient $AGENTTS_NAMESPACE: submit + drive + query with no flag.
  const amb = cli(
    ["run", WORKFLOW, "--run-id", "amb1", "--adapter", "direct",
     "--input", JSON.stringify({ mode: "exec", counterFile: path.join(sd, "counter.txt"), label: "amb", n: 0 }),
     "--state-dir", sd],
    { AGENTTS_NAMESPACE: "proj-a" },
  );
  const ambDrive = cli(["queue", "run", "--adapter", "direct", "--state-dir", sd],
    { AGENTTS_NAMESPACE: "proj-a" });
  check(amb.rc === 0 && amb.out.includes("namespace: proj-a") && ambDrive.rc === 0 &&
      latestEntry(sd, "amb1")?.namespace === "proj-a" &&
      latestEntry(sd, "amb1")?.status === "done",
    `A OK: $AGENTTS_NAMESPACE ambient submit+drive lands in proj-a (${amb.out.trim().split("\n").join(" ")})`);
  const removeHeld = cli(["namespace", "remove", "proj-a", "--state-dir", sd]);
  const removeDefault = cli(["namespace", "remove", "default", "--state-dir", sd]);
  const removeUnknown = cli(["namespace", "remove", "nope", "--state-dir", sd]);
  const removeEmpty = cli(["namespace", "remove", "proj-b", "--state-dir", sd]);
  check(removeHeld.rc === 1 && /still holds 1 run/.test(removeHeld.err) &&
      removeDefault.rc === 1 && /implicit/.test(removeDefault.err) &&
      removeUnknown.rc === 1 && /no namespace/.test(removeUnknown.err) &&
      removeEmpty.rc === 0,
    `A OK: remove held/default/unknown refused named, empty removed`);
}

// ---------------------------------------------------------------- B
{
  const sd = stateDirFor("isolation");
  addNs(sd, "proj-a");
  addNs(sd, "proj-b");
  const sub = submit(sd, "a1", "exec", { ns: "proj-a", label: "a-work", extraArgs: ["--search-attr", "team=a"] });
  check(sub.rc === 0 && sub.out.includes("namespace: proj-a"), `B OK: proj-a submit (${sub.rc})`);
  // No cross-see from default or proj-b.
  const sees: string[] = [];
  for (const ns of [undefined, "proj-b"] as const) {
    const tag = ns ?? "default";
    const q = cli(["query", "a1", ...nsArgs(ns), "--state-dir", sd]);
    if (!(q.rc === 1 && /no run a1/.test(q.err) && !/proj-a|queued/.test(q.err))) sees.push(`${tag}:query`);
    const r = cli(["result", "a1", ...nsArgs(ns), "--state-dir", sd]);
    if (!/pending/.test(r.out) || /a-work/.test(r.out)) sees.push(`${tag}:result`);
    const st = cli(["status", "a1", ...nsArgs(ns), "--state-dir", sd]);
    if (st.rc === 0 || /a-work|proj-a/.test(st.out)) sees.push(`${tag}:status`);
    const runs = cli(["runs", "--json", ...nsArgs(ns), "--state-dir", sd]);
    if (runs.out.includes("a1")) sees.push(`${tag}:runs`);
    const ql = cli(["queue", "list", ...nsArgs(ns), "--state-dir", sd]);
    if (ql.out.includes("a1")) sees.push(`${tag}:queue-list`);
    const search = cli(["search", "--attr", "team=a", "--json", ...nsArgs(ns), "--state-dir", sd]);
    if (search.out.includes("a1")) sees.push(`${tag}:search`);
    const inbox = cli(["inbox", "--json", ...nsArgs(ns), "--state-dir", sd]);
    if (inbox.out.includes("a1")) sees.push(`${tag}:inbox`);
    const sub2 = cli(["subscribe", "a1", "--timeout-ms", "200", ...nsArgs(ns), "--state-dir", sd]);
    if (sub2.rc === 0 || /a-work/.test(sub2.out)) sees.push(`${tag}:subscribe`);
    const budget = cli(["budget", "a1", ...nsArgs(ns), "--state-dir", sd]);
    if (budget.rc === 0) sees.push(`${tag}:budget`);
    const profile = cli(["profile", "a1", ...nsArgs(ns), "--state-dir", sd]);
    if (profile.rc === 0 || /a-work/.test(profile.out)) sees.push(`${tag}:profile`);
    const watchdog = cli(["watchdog", "--json", ...nsArgs(ns), "--state-dir", sd]);
    if (watchdog.out.includes("a1")) sees.push(`${tag}:watchdog`);
    const deliveries = cli(["deliveries", "--json", ...nsArgs(ns), "--state-dir", sd]);
    if (deliveries.out.includes("a1")) sees.push(`${tag}:deliveries`);
  }
  check(sees.length === 0, `B OK: no cross-see from default/proj-b (${sees.join(",") || "clean"})`);
  // No cross-cancel / cross-touch.
  const touches: string[] = [];
  for (const ns of [undefined, "proj-b"] as const) {
    const tag = ns ?? "default";
    const cancel = cli(["cancel", "a1", ...nsArgs(ns), "--state-dir", sd]);
    if (!(cancel.rc === 1 && /no run a1/.test(cancel.err))) touches.push(`${tag}:cancel`);
    const inboxCancel = cli(["inbox", "cancel", "a1", ...nsArgs(ns), "--state-dir", sd]);
    if (inboxCancel.rc === 0) touches.push(`${tag}:inbox-cancel`);
    const gate = cli(["deliver-gate", "a1", '{"answer":"yes"}', ...nsArgs(ns), "--state-dir", sd]);
    if (gate.rc === 0) touches.push(`${tag}:deliver-gate`);
    const signal = cli(["signal", "a1", "approve", '{"answer":"yes"}', ...nsArgs(ns), "--state-dir", sd]);
    if (signal.rc === 0) touches.push(`${tag}:signal`);
    const fork = cli(["fork", "a1", "--at-trap", "0", ...nsArgs(ns), "--state-dir", sd]);
    if (fork.rc === 0) touches.push(`${tag}:fork`);
    const replay = cli(["replay", "a1", ...nsArgs(ns), "--state-dir", sd]);
    if (replay.rc === 0) touches.push(`${tag}:replay`);
    const keep = cli(["queue", "keep", "a1", ...nsArgs(ns), "--state-dir", sd]);
    if (keep.rc === 0) touches.push(`${tag}:keep`);
    const budgetSet = cli(["budget", "a1", "--max-tokens", "10", ...nsArgs(ns), "--state-dir", sd]);
    if (budgetSet.rc === 0) touches.push(`${tag}:budget-set`);
  }
  check(touches.length === 0 && latestEntry(sd, "a1")?.status === "queued" &&
      latestEntry(sd, "a1")?.keep === undefined,
    `B OK: no cross-cancel/touch, run untouched (${touches.join(",") || "clean"})`);
  // Other namespaces' queue run does not drive it.
  drive(sd);
  drive(sd, "proj-b");
  check(counter(sd).length === 0 && latestEntry(sd, "a1")?.status === "queued",
    `B OK: default/proj-b queue run does not drive proj-a work`);
  const drv = drive(sd, "proj-a");
  const r = result(sd, "a1", "proj-a");
  check(drv.rc === 0 && r.value === "a-work" && counter(sd).join() === "a-work" &&
      query(sd, "a1", "proj-a")?.namespace === "proj-a",
    `B OK: own namespace drives + reads (${r.value})`);
  // Deliveries scoped.
  cli(["deliver-result", "a1", "--namespace", "proj-a", "--state-dir", sd]);
  const delB = cli(["deliveries", "--json", "--namespace", "proj-b", "--state-dir", sd]);
  const delA = cli(["deliveries", "--json", "--namespace", "proj-a", "--state-dir", sd]);
  check(!delB.out.includes("a1") && delA.out.includes("a1"),
    `B OK: deliveries visible only in owning namespace`);
}

// ---------------------------------------------------------------- C
{
  const sd = stateDirFor("gates");
  addNs(sd, "proj-a");
  addNs(sd, "proj-b");
  submit(sd, "gate-a", "gate", { ns: "proj-a", label: "gate-work" });
  submit(sd, "sig-a", "signal", { ns: "proj-a", label: "sig-work" });
  drive(sd, "proj-a");
  const inboxB = cli(["inbox", "--json", "--namespace", "proj-b", "--state-dir", sd]);
  const inboxA = cli(["inbox", "--json", "--namespace", "proj-a", "--state-dir", sd]);
  check(inboxB.rc === 0 && !inboxB.out.includes("gate-a") &&
      inboxA.rc === 2 && inboxA.out.includes("gate-a") && inboxA.out.includes("sig-a"),
    `C OK: inbox lists held decisions only in their namespace`);
  const gateB = cli(["deliver-gate", "gate-a", '{"answer":"yes"}', "--namespace", "proj-b", "--state-dir", sd]);
  const resumeB = cli(["inbox", "resume", "gate-a", '{"answer":"yes"}', "--namespace", "proj-b", "--state-dir", sd]);
  const signalB = cli(["signal", "sig-a", "approve", '{"answer":"yes"}', "--namespace", "proj-b", "--state-dir", sd]);
  check(gateB.rc === 1 && resumeB.rc === 1 && signalB.rc === 1 &&
      latestEntry(sd, "gate-a")?.status === "held" && counter(sd).length === 0,
    `C OK: cross-namespace gate/signal answers refused, runs still held`);
  const resumeA = cli(["inbox", "resume", "gate-a", '{"answer":"yes"}', "--namespace", "proj-a", "--state-dir", sd]);
  const signalA = cli(["signal", "sig-a", "approve", '{"answer":"yes"}', "--namespace", "proj-a", "--state-dir", sd]);
  drive(sd, "proj-a");
  check(resumeA.rc === 0 && signalA.rc === 0 &&
      counter(sd).sort().join() === "gate-work,sig-work",
    `C OK: own namespace answers resume both (${counter(sd).join(",")})`);
}

// ---------------------------------------------------------------- D
{
  const sd = stateDirFor("groups-keys");
  addNs(sd, "proj-a");
  addNs(sd, "proj-b");
  submit(sd, "ga", "exec", { ns: "proj-a", label: "ga", extraArgs: ["--concurrency-group", "deploy"] });
  const gb = submit(sd, "gb", "exec", {
    ns: "proj-b", label: "gb",
    extraArgs: ["--concurrency-group", "deploy", "--cancel-in-progress"],
  });
  check(gb.rc === 0 && latestEntry(sd, "ga")?.status === "queued" &&
      !gb.out.includes("superseded"),
    `D OK: cancel-in-progress in proj-b does not supersede proj-a group lane`);
  const ga2 = submit(sd, "ga2", "exec", {
    ns: "proj-a", label: "ga2",
    extraArgs: ["--concurrency-group", "deploy", "--cancel-in-progress"],
  });
  check(ga2.rc === 0 && latestEntry(sd, "ga")?.status === "cancelled" &&
      latestEntry(sd, "gb")?.status === "queued",
    `D OK: same-namespace supersede still cancels its own lane only`);
  const k1 = submit(sd, "ka", "exec", { ns: "proj-a", label: "ka", extraArgs: ["--idempotency-key", "same-key"] });
  const k2 = submit(sd, "kb", "exec", { ns: "proj-b", label: "kb", extraArgs: ["--idempotency-key", "same-key"] });
  const k1dup = submit(sd, "ka", "exec", { ns: "proj-a", label: "ka", extraArgs: ["--idempotency-key", "same-key"] });
  check(k1.rc === 0 && k2.rc === 0 && !k2.out.includes("duplicate") &&
      k1dup.out.includes("duplicate"),
    `D OK: idempotency key scoped per namespace, dup still dup at home`);
  const collide = submit(sd, "ga2", "exec", { ns: "proj-b", label: "evil" });
  check(collide.rc === 1 && /already exists/.test(collide.err) &&
      !/proj-a|queued|done|cancelled/.test(collide.err),
    `D OK: cross-namespace runId collision generic, nothing named (${collide.err.trim().slice(0, 140)})`);
}

// ---------------------------------------------------------------- E
{
  const sd = stateDirFor("artifacts-env");
  addNs(sd, "proj-a");
  addNs(sd, "proj-b");
  submit(sd, "put-a", "artifact-put", { ns: "proj-a", label: "a-report", n: 1 });
  drive(sd, "proj-a");
  submit(sd, "get-b", "artifact-get", { ns: "proj-b", label: "get-b" });
  drive(sd, "proj-b");
  const getB = result(sd, "get-b", "proj-b");
  const listB = cli(["artifact", "list", "--json", "--namespace", "proj-b", "--state-dir", sd]);
  const cliGetB = cli(["artifact", "get", "report", "--namespace", "proj-b", "--state-dir", sd]);
  check(getB.errorName === "ArtifactRefusal" && /not found/.test(getB.errorMessage) &&
      !listB.out.includes("report") && cliGetB.rc === 1,
    `E OK: proj-b cannot see/get proj-a artifact (${getB.errorName})`);
  submit(sd, "put-b", "artifact-put", { ns: "proj-b", label: "b-report", n: 2 });
  drive(sd, "proj-b");
  submit(sd, "get-a", "artifact-get", { ns: "proj-a", label: "get-a" });
  submit(sd, "get-b2", "artifact-get", { ns: "proj-b", label: "get-b2" });
  drive(sd, "proj-a");
  drive(sd, "proj-b");
  check(result(sd, "get-a", "proj-a").value === "a-report:1" &&
      result(sd, "get-b2", "proj-b").value === "b-report:2",
    `E OK: same artifact name, two namespaces, each reads its own`);
  // Environments: prod defined only in proj-a.
  const envA = cli(["env", "add", "prod", "--secret", "API_KEY=A_PROD_KEY", "--namespace", "proj-a", "--state-dir", sd]);
  const envListB = cli(["env", "list", "--json", "--namespace", "proj-b", "--state-dir", sd]);
  const envRemoveB = cli(["env", "remove", "prod", "--namespace", "proj-b", "--state-dir", sd]);
  check(envA.rc === 0 && !envListB.out.includes("prod") && envRemoveB.rc === 1 &&
      !/A_PROD_KEY/.test(envRemoveB.err),
    `E OK: environment invisible + unremovable cross-namespace, refs not named`);
  submit(sd, "env-b", "env", { ns: "proj-b", label: "env-b" });
  cli(["queue", "run", "--adapter", "direct", "--namespace", "proj-b", "--state-dir", sd],
    { A_PROD_KEY: "a-secret-value" });
  const envB = result(sd, "env-b", "proj-b");
  check(envB.errorName === "EnvironmentRefusal" && /not defined/.test(envB.errorMessage) &&
      !/A_PROD_KEY|a-secret/.test(envB.errorMessage),
    `E OK: proj-b exec cannot use proj-a environment (${envB.errorName})`);
  submit(sd, "env-a", "env", { ns: "proj-a", label: "env-a" });
  cli(["queue", "run", "--adapter", "direct", "--namespace", "proj-a", "--state-dir", sd],
    { A_PROD_KEY: "a-secret-value" });
  check(result(sd, "env-a", "proj-a").value === "len-14",
    `E OK: proj-a exec injects its own secret (${result(sd, "env-a", "proj-a").value})`);
}

// ---------------------------------------------------------------- F
{
  const sd = stateDirFor("triggers");
  addNs(sd, "proj-a");
  addNs(sd, "proj-b");
  const inputFor = (label: string) => JSON.stringify({
    mode: "exec", counterFile: path.join(sd, "counter.txt"), label, n: 0,
  });
  // Automations: same rule name in both, fires only at home.
  for (const ns of ["proj-a", "proj-b"]) {
    const add = cli(["automation", "add", "after", "--on", "done", "--run", WORKFLOW,
      "--input", inputFor(`auto-${ns}`), "--match-run-id", `src-${ns}`,
      "--namespace", ns, "--state-dir", sd]);
    check(add.rc === 0, `F OK: automation rule added in ${ns} (${add.rc} ${add.err.trim().slice(0, 120)})`);
  }
  const listB = cli(["automation", "list", "--json", "--namespace", "proj-b", "--state-dir", sd]);
  check(listB.out.includes("auto-proj-b") && !listB.out.includes("auto-proj-a"),
    `F OK: automation list scoped`);
  submit(sd, "src-proj-a", "exec", { ns: "proj-a", label: "src-a" });
  drive(sd, "proj-a");
  check(counter(sd).join() === "src-a,auto-proj-a" &&
      queueEntries(sd).every((e) => e.namespace === "proj-a" || e.namespace === undefined) &&
      !counter(sd).includes("auto-proj-b"),
    `F OK: proj-a done fired only proj-a rule, triggered run in proj-a (${counter(sd).join(",")})`);
  // Schedules: same name both, due slot fires per namespace check.
  for (const ns of ["proj-a", "proj-b"]) {
    const add = cli(["schedule", "add", "tick", "--run", WORKFLOW, "--in", "1s",
      "--input", inputFor(`sched-${ns}`), "--namespace", ns, "--state-dir", sd]);
    check(add.rc === 0, `F OK: schedule added in ${ns} (${add.rc} ${add.err.trim().slice(0, 120)})`);
  }
  await sleep(1200);
  drive(sd, "proj-b");
  check(counter(sd).includes("sched-proj-b") && !counter(sd).includes("sched-proj-a"),
    `F OK: proj-b queue run fired only proj-b schedule (${counter(sd).join(",")})`);
  drive(sd, "proj-a");
  check(counter(sd).includes("sched-proj-a"),
    `F OK: proj-a schedule fires on proj-a drive, not lost`);
  // Assets: same name both watching one file.
  const watch = path.join(sd, "data.txt");
  fs.writeFileSync(watch, "v1");
  for (const ns of ["proj-a", "proj-b"]) {
    const add = cli(["asset", "add", "data", "--watch", watch, "--run", WORKFLOW,
      "--input", inputFor(`asset-${ns}`), "--namespace", ns, "--state-dir", sd]);
    check(add.rc === 0, `F OK: asset added in ${ns} (${add.rc} ${add.err.trim().slice(0, 120)})`);
  }
  fs.writeFileSync(watch, "v2");
  drive(sd, "proj-b");
  check(counter(sd).includes("asset-proj-b") && !counter(sd).includes("asset-proj-a"),
    `F OK: proj-b drive fired only proj-b asset (${counter(sd).join(",")})`);
  drive(sd, "proj-a");
  check(counter(sd).includes("asset-proj-a"),
    `F OK: proj-a asset baseline untouched by proj-b check, fires at home`);
  const triggered = queueEntries(sd).filter((e) => e.automation || e.schedule || e.asset);
  check(triggered.length >= 5 && triggered.every((e) => typeof e.namespace === "string"),
    `F OK: every triggered run stamped with its namespace (${triggered.length} triggered)`);
}

// ---------------------------------------------------------------- G
{
  const sd = stateDirFor("inherit");
  addNs(sd, "proj-a");
  addNs(sd, "proj-b");
  submit(sd, "parent-a", "child", { ns: "proj-a", label: "kid" });
  drive(sd, "proj-a");
  // the detached child enqueues during the parent's drive; a
  // second drive pass runs it (queue run is one pass by design)
  drive(sd, "proj-a");
  const parent = result(sd, "parent-a", "proj-a");
  const childId = String(parent.value).split(":")[1];
  check(parent.value.startsWith("child:") && latestEntry(sd, childId)?.namespace === "proj-a" &&
      latestEntry(sd, childId)?.status === "done" && counter(sd).includes("child-kid") &&
      query(sd, childId, "proj-b") === null,
    `G OK: detached child inherits namespace, invisible cross-namespace (${parent.value})`);
  submit(sd, "can-a", "can", { ns: "proj-a", label: "can" });
  drive(sd, "proj-a");
  check(latestEntry(sd, "can-a-can-1")?.namespace === "proj-a" &&
      result(sd, "can-a-can-1", "proj-a").value === "final-1" &&
      query(sd, "can-a-can-1", "proj-b") === null,
    `G OK: continue-as-new successor inherits namespace`);
  const forkB = cli(["fork", "parent-a", "--at-trap", "0", "--namespace", "proj-b", "--state-dir", sd]);
  const forkA = cli(["fork", "parent-a", "--at-trap", "0", "--as", "fork-a", "--namespace", "proj-a", "--state-dir", sd]);
  drive(sd, "proj-a");
  check(forkB.rc === 1 && forkA.rc === 0 && latestEntry(sd, "fork-a")?.namespace === "proj-a",
    `G OK: fork refused cross-namespace, inherits at home`);
  const diffB = cli(["replay", "diff", "parent-a", "fork-a", "--namespace", "proj-b", "--state-dir", sd]);
  check(diffB.rc === 1 && /no run parent-a/.test(diffB.err),
    `G OK: replay diff cross-namespace refused as unknown`);
}

// ---------------------------------------------------------------- H
{
  const sd = stateDirFor("from-chat");
  addNs(sd, "proj-a");
  addNs(sd, "proj-b");
  const instruction = JSON.stringify({
    title: "ns chat",
    steps: [{ kind: "exec", cmd: "echo", args: ["chat-hello"] }],
  });
  const createdA = cli(["from-chat", instruction, "--as", "chat-a", "--adapter", "direct",
    "--namespace", "proj-a", "--state-dir", sd]);
  check(createdA.rc === 0 && createdA.out.includes('"gatedFirstRun": true'),
    `H OK: proj-a first from-chat gated`);
  drive(sd, "proj-a");
  cli(["signal", "chat-a", "chat-approve", '{"answer":"approve"}', "--namespace", "proj-a", "--state-dir", sd]);
  drive(sd, "proj-a");
  const secondA = cli(["from-chat", instruction, "--as", "chat-a2", "--adapter", "direct",
    "--namespace", "proj-a", "--state-dir", sd]);
  const firstB = cli(["from-chat", instruction, "--as", "chat-b", "--adapter", "direct",
    "--namespace", "proj-b", "--state-dir", sd]);
  check(secondA.out.includes('"gatedFirstRun": false') &&
      firstB.out.includes('"gatedFirstRun": true'),
    `H OK: approval ungates proj-a only; proj-b first run still gated`);
}

// ---------------------------------------------------------------- I
{
  const sd = stateDirFor("hostile");
  addNs(sd, "proj-a");
  const dup = cli(["run", WORKFLOW, "--run-id", "h1", "--adapter", "direct",
    "--input", JSON.stringify({ mode: "exec", counterFile: path.join(sd, "counter.txt"), label: "h", n: 0 }),
    "--namespace", "proj-a", "--namespace", "proj-a", "--state-dir", sd]);
  const missing = cli(["query", "h1", "--namespace", "--state-dir", sd]);
  const garbage = cli(["query", "h1", "--namespace", "../etc", "--state-dir", sd]);
  const unknownFlag = cli(["namespace", "add", "proj-c", "--bogus", "x", "--state-dir", sd]);
  const unknownSub = cli(["namespace", "explode", "--state-dir", sd]);
  check(dup.rc === 1 && /given 2 times/.test(dup.err) &&
      missing.rc === 1 && /needs a namespace name/.test(missing.err) &&
      garbage.rc === 1 && /namespace refused/.test(garbage.err) &&
      unknownFlag.rc === 1 && unknownSub.rc === 1 &&
      queueEntries(sd).length === 0,
    `I OK: dup/missing/garbage --namespace + namespace verb garbage refused named`);
  // Corrupt registry fails closed for default too.
  fs.writeFileSync(path.join(sd, "namespaces.json"), "{corrupt");
  const corruptDefault = cli(["runs", "--state-dir", sd]);
  const corruptNs = cli(["runs", "--namespace", "proj-a", "--state-dir", sd]);
  check(corruptDefault.rc === 1 && /registry .* corrupt/.test(corruptDefault.err) &&
      corruptNs.rc === 1 && /registry .* corrupt/.test(corruptNs.err),
    `I OK: corrupt registry fails closed incl. default`);
}

// ---------------------------------------------------------------- J
{
  const sd = stateDirFor("kill");
  addNs(sd, "proj-a");
  addNs(sd, "proj-b");
  submit(sd, "kill-a", "slow", { ns: "proj-a", label: "kill-work" });
  const driver = cliAsync(
    ["queue", "run", "--adapter", "direct", "--namespace", "proj-a", "--state-dir", sd], true);
  const saw = await waitFor(() => counter(sd).join() === "kill-work", 60_000, "slow exec in flight");
  check(saw, `J OK: slow exec in flight before kill (counter=${counter(sd).join(",")})`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const qB = cli(["query", "kill-a", "--namespace", "proj-b", "--state-dir", sd]);
  const cancelB = cli(["cancel", "kill-a", "--namespace", "proj-b", "--state-dir", sd]);
  check(qB.rc === 1 && cancelB.rc === 1 && query(sd, "kill-a", "proj-a") !== null,
    `J OK: killed run still invisible/uncancellable cross-shift cross-namespace`);
  drive(sd, "proj-b");
  check(latestEntry(sd, "kill-a")?.status !== "done",
    `J OK: proj-b drive does not repair/drive proj-a stranded run`);
  const drv2 = drive(sd, "proj-a");
  const r = result(sd, "kill-a", "proj-a");
  check(drv2.rc === 0 && r.value === "kill-work" &&
      latestEntry(sd, "kill-a")?.status === "done",
    `J OK: restart in proj-a finishes exactly once (${r.value} counter=${counter(sd).join(",")})`);
}

// ---------------------------------------------------------------- K
{
  const sd = stateDirFor("mock");
  addNs(sd, "proj-a");
  submit(sd, "mock-a", "mock-pure", { ns: "proj-a", label: "mock-hello", adapter: "mock" });
  const drv = cli(["queue", "run", "--adapter", "mock", "--namespace", "proj-a", "--state-dir", sd]);
  check(drv.rc === 0 && result(sd, "mock-a", "proj-a").value === "mock-hello" &&
      query(sd, "mock-a") === null,
    `K OK: mock run in namespace, invisible to default`);
}

console.log(
  FAILURES.length
    ? `FAIL namespaces: ${FAILURES.length}/${checks} checks failed`
    : `PASS namespaces: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
