#!/usr/bin/env bun
/**
 * Delegation trap (PM sequence 2026-12-23d slice 5).
 *   A. Registry: add/list/remove, duplicate/no-cmd/bad-flag
 *      refused named, namespace-scoped, corrupt fails closed.
 *   B. Basic: handoff round-trip with context, journal
 *      delegation-begin/-return hashes only (payloads
 *      absent), timeline plain words.
 *   C. Timeout/failure: slow role throws DelegationTimeout
 *      named kind timeout; failing/garbage role throws
 *      DelegationFailed named.
 *   D. Hostile: unknown role / empty task / secret role /
 *      secret context key / bad timeout / secret+unknown
 *      field refused named DelegationRefusal, only the
 *      clean delegation journaled; direct-trap garbage same.
 *   E. Cross-shift: driver SIGKILLed in slow exec after
 *      delegation; restart same result, role ran exactly
 *      once, events journaled once.
 *   F. Mock leg: host-owned delegation identical.
 *   DELEGATION_WORKDIR=<dir> bun tests/test-delegation.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-delegation.ts");
const WORKDIR = process.env.DELEGATION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "delegation-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const FAILURES: string[] = [];
let checks = 0;
function check(cond: boolean, msg: string): void {
  checks++;
  if (cond) console.log(msg);
  else { console.log(`FAIL: ${msg}`); FAILURES.push(msg); }
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);
function cli(args: string[]): { rc: number; out: string; err: string } {
  const env = { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" };
  delete env.AGENTTS_NAMESPACE; delete env.AGENTTS_NAMESPACE_TOKEN;
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], { encoding: "utf8", env });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function cliAsync(args: string[]) {
  const env = { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" };
  delete env.AGENTTS_NAMESPACE;
  const p = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], { env, detached: true });
  let out = "", err = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
  const done = new Promise<{ rc: number; out: string; err: string }>((resolve) =>
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err })));
  return { done, pid: p.pid ?? -1 };
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name); fs.mkdirSync(d, { recursive: true }); return d;
}
function submit(sd: string, runId: string, mode: string, opts: { adapter?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold", "--input", JSON.stringify({ mode, label: runId }),
    "--state-dir", sd]);
}
function drive(sd: string, opts: { adapter?: string } = {}) {
  return cli(["queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    "--state-dir", sd]);
}
function result(sd: string, runId: string): any {
  const r = cli(["result", runId, "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return { __raw: r.out, __err: r.err, __rc: r.rc }; }
}
function queueStatus(sd: string, runId: string): string | undefined {
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  const entries = (Array.isArray(q) ? q : q.entries).filter((e: any) => e.runId === runId);
  return entries[entries.length - 1]?.status;
}
function journalEvents(sd: string, runId: string): any[] {
  const p = path.join(sd, "journals", `${runId}.journal`);
  const raw = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  return raw.split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
function delegationEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("delegation-"));
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (cond()) return true; await sleep(50); }
  check(false, `timeout waiting for: ${what}`); return false;
}
function runMode(sd: string, runId: string, mode: string, opts: { adapter?: string } = {}) {
  const s = submit(sd, runId, mode, opts);
  const d = drive(sd, opts);
  return { result: result(sd, runId), err: `${s.err} ${d.err}`.trim() };
}


// Role scripts. The counting role appends to a counter
// file baked into the script; its result carries the
// count so the kill leg proves no re-run.
const scripts = stateDirFor("scripts");
const counterFile = path.join(scripts, "count.txt");
function roleScript(name: string, body: string): string {
  const p = path.join(scripts, name);
  fs.writeFileSync(p, body); fs.chmodSync(p, 0o755); return p;
}
const researcherRole = roleScript("researcher.sh",
  `#!/bin/sh\ninput=$(cat)\ntask=$(printf '%s' "$input" | sed -n 's/.*"task":"\\([^"]*\\)".*/\\1/p')\ntopic=$(printf '%s' "$input" | sed -n 's/.*"topic":"\\([^"]*\\)".*/\\1/p')\nprintf '{"result":{"echo":"%s","topic":"%s"}}' "$task" "$topic"\n`);
const countingRole = roleScript("counting.sh",
  `#!/bin/sh\ncat >/dev/null\nprintf 'count\\n' >> "${counterFile}"\nc=$(wc -l < "${counterFile}" | tr -d ' ')\nprintf '{"result":{"count":%s}}' "$c"\n`);
const slowRole = roleScript("slow.sh",
  `#!/bin/sh\ncat >/dev/null\nsleep 5\nprintf '{"result":"too late"}'\n`);
const failRole = roleScript("fail.sh",
  `#!/bin/sh\ncat >/dev/null\nprintf 'role down\\n' >&2\nexit 3\n`);
const garbageRole = roleScript("garbage.sh",
  `#!/bin/sh\ncat >/dev/null\nprintf '{"nope":1}'\n`);
function registerRoles(sd: string): void {
  for (const [name, cmd] of [["researcher", researcherRole], ["counting", countingRole],
    ["slow", slowRole], ["fail", failRole], ["garbage", garbageRole]] as const) {
    const r = cli(["role", "add", name, "--cmd", cmd, "--state-dir", sd]);
    if (r.rc !== 0) check(false, `register ${name}: ${r.err}`);
  }
}
function count(): number {
  return fs.existsSync(counterFile)
    ? fs.readFileSync(counterFile, "utf8").split("\n").filter(Boolean).length : 0;
}

// ---------------------------------------------------------------- A. registry
{
  const sd = stateDirFor("registry");
  registerRoles(sd);
  const list = cli(["role", "list", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.roles.length === 5 && parsed.roles[0].name === "counting",
    `A OK: role list names 5 registered roles`);
  const dup = cli(["role", "add", "researcher", "--cmd", researcherRole, "--state-dir", sd]);
  check(dup.rc === 1 && dup.err.includes("already exists"), `A OK: duplicate role refused named`);
  const noCmd = cli(["role", "add", "x-role", "--state-dir", sd]);
  check(noCmd.rc === 1 && noCmd.err.includes("needs --cmd"), `A OK: add without --cmd refused named`);
  const badFlag = cli(["role", "add", "x-role", "--cmd", researcherRole, "--bogus", "1", "--state-dir", sd]);
  check(badFlag.rc === 1 && badFlag.err.includes("unknown flag"), `A OK: unknown flag refused named`);
  const rm = cli(["role", "remove", "fail", "--state-dir", sd]);
  const rmAgain = cli(["role", "remove", "fail", "--state-dir", sd]);
  check(rm.rc === 0 && rmAgain.rc === 1 && rmAgain.err.includes("no role"),
    `A OK: remove works once, second remove refused named`);
  cli(["role", "add", "fail", "--cmd", failRole, "--state-dir", sd]);
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  const crossList = cli(["role", "list", "--json", "--namespace", "proj-a", "--state-dir", sd]);
  check(JSON.parse(crossList.out).roles.length === 0,
    `A OK: role registry is namespace-scoped (proj-a sees none)`);
  const sd2 = stateDirFor("corrupt");
  fs.mkdirSync(path.join(sd2, "roles"), { recursive: true });
  fs.writeFileSync(path.join(sd2, "roles", "default.json"), "{not json");
  const corrupt = cli(["role", "list", "--state-dir", sd2]);
  check(corrupt.rc === 1 && corrupt.err.includes("corrupt"),
    `A OK: corrupt role registry fails closed named`);
}

// ---------------------------------------------------------------- B. basic
{
  const sd = stateDirFor("basic"); registerRoles(sd);
  const r = runMode(sd, "deleg-b1", "basic");
  check(queueStatus(sd, "deleg-b1") === "done" &&
    r.result?.value === 'basic:role=researcher:result={"echo":"summarize-deleg-b1","topic":"deploys"}',
    `B OK: delegation round-trip task+context -> result (${r.result?.value} ${r.err.slice(0, 200)})`);
  const ev = delegationEvents(sd, "deleg-b1");
  check(ev.map((e) => e.event).join(",") === "delegation-begin,delegation-return" &&
    ev[0].role === "researcher" && typeof ev[0].taskHash === "string" &&
    typeof ev[0].contextHash === "string" && typeof ev[1].resultHash === "string",
    `B OK: delegation-begin/-return journaled with hashes`);
  check(!JSON.stringify(ev).includes("summarize-deleg-b1"),
    `B OK: delegation events carry no task payload (hash only)`);
  const tl = cli(["timeline", "deleg-b1", "--state-dir", sd]);
  check(tl.out.includes('delegated to role "researcher"') &&
    tl.out.includes('delegation to role "researcher" returned'),
    `B OK: timeline names the delegation in plain words`);
}

// ---------------------------------------------------------------- C. timeout/failure
{
  const sd = stateDirFor("timeout"); registerRoles(sd);
  const t = runMode(sd, "deleg-c1", "timeout");
  const tlines = (t.result?.lines ?? []).join("\n");
  check(t.result?.value === "timeout-caught" &&
    tlines.includes("DelegationTimeout") && tlines.includes("timed out after 300ms") &&
    delegationEvents(sd, "deleg-c1").some((e) => e.event === "delegation-failed" && e.kind === "timeout"),
    `C OK: slow role throws DelegationTimeout named, journaled kind timeout (${tlines.slice(0, 200)})`);
  for (const mode of ["fail", "garbage"]) {
    const f = runMode(sd, `deleg-c-${mode}`, mode);
    const flines = (f.result?.lines ?? []).join("\n");
    check(f.result?.value === `${mode}-caught` &&
      flines.includes("DelegationFailed") &&
      delegationEvents(sd, `deleg-c-${mode}`).some((e) => e.event === "delegation-failed"),
      `C OK: ${mode} role throws DelegationFailed named, journaled (${flines.slice(0, 200)})`);
  }
}

// ---------------------------------------------------------------- D. hostile
{
  const sd = stateDirFor("hostile"); registerRoles(sd);
  const r = runMode(sd, "deleg-d1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("unknown-role DelegationRefusal") && lines.includes("not registered") &&
    lines.includes("empty-task DelegationRefusal") &&
    lines.includes("secret-role DelegationRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-context DelegationRefusal") &&
    lines.includes("bad-timeout DelegationRefusal") &&
    lines.includes("secret-field DelegationRefusal") &&
    lines.includes("unknown-field DelegationRefusal") &&
    lines.includes('clean role=researcher:result={"echo":"clean-task","topic":""}'),
    `D OK: hostile specs refused named, clean delegation intact (${lines.slice(0, 700)})`);
  check(delegationEvents(sd, "deleg-d1").length === 2,
    `D OK: only the clean delegation begin+return journaled`);
  const d = runMode(sd, "deleg-d2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage DelegationRefusal") &&
    dlines.includes("direct-secret DelegationRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-unknown-role DelegationRefusal") &&
    dlines.includes('clean role=researcher:result={"echo":"direct-clean","topic":""}'),
    `D OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- E. kill cross-shift
{
  const sd = stateDirFor("kill"); registerRoles(sd);
  const before = count();
  check(submit(sd, "deleg-e1", "kill").rc === 0, `E OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => delegationEvents(sd, "deleg-e1").some((e) => e.event === "delegation-return"),
    60_000, "delegation returned, slow exec running");
  check(saw, `E OK: delegation returned + journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "deleg-e1") !== "done") drv2 = drive(sd);
  const r = result(sd, "deleg-e1");
  const ev = delegationEvents(sd, "deleg-e1");
  check(drv2.rc === 0 && queueStatus(sd, "deleg-e1") === "done" &&
    String(r.value).startsWith(`kill:slow-done:role=counting:result={"count":${before + 1}}`) &&
    count() === before + 1 &&
    ev.filter((e) => e.event === "delegation-begin").length === 1 &&
    ev.filter((e) => e.event === "delegation-return").length === 1,
    `E OK: SIGKILL restart same result exactly once, role ran once (rc=${drv2.rc} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- F. mock
{
  const sd = stateDirFor("mock"); registerRoles(sd);
  const r = runMode(sd, "deleg-f1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "deleg-f1") === "done" &&
    String(r.result?.value).includes('result={"echo":"summarize-deleg-f1","topic":"deploys"}'),
    `F OK: mock leg — host-owned delegation identical (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
