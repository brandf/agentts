#!/usr/bin/env bun
/**
 * Routing trap (PM sequence 2026-12-23f slice 7).
 *   A. Basic: first-match exact across equals/gte/
 *      contains/exists/notEquals + dotted field,
 *      default target, deterministic repeat; journal
 *      + timeline + routing list query.
 *   B. Hostile: no-match, empty/oversized rules,
 *      bad target/field/op, secret key/target/name/
 *      field, unknown field refused named
 *      RoutingRefusal, only clean routes journaled;
 *      direct-trap garbage same.
 *   C. Cross-shift: route, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the decision exactly once, routes on.
 *   D. Mock leg: host-owned routing identical.
 *   ROUTING_WORKDIR=<dir> bun tests/test-routing.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-routing.ts");
const WORKDIR = process.env.ROUTING_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "routing-"));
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
function submit(sd: string, runId: string, mode: string,
  opts: { adapter?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold",
    "--input", JSON.stringify({ mode, label: runId }),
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
function routingEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["routing-routed"].includes(e.event));
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (cond()) return true; await sleep(50); }
  check(false, `timeout waiting for: ${what}`); return false;
}
function runMode(sd: string, runId: string, mode: string,
  opts: { adapter?: string } = {}) {
  const s = submit(sd, runId, mode, opts);
  const d = drive(sd, opts);
  return { result: result(sd, runId), err: `${s.err} ${d.err}`.trim() };
}


// ---------------------------------------------------------------- A. basic
{
  const sd = stateDirFor("basic");
  const r = runMode(sd, "routing-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "routing-a1") === "done" &&
    lines.includes("triage:target=vip-desk:rule=0:reason=rule:rules=5") &&
    lines.includes("triage:target=big-orders:rule=1:reason=rule") &&
    lines.includes("triage:target=urgent:rule=2:reason=rule") &&
    lines.includes("triage:target=has-coupon:rule=3:reason=rule") &&
    lines.includes("triage:target=non-us:rule=4:reason=rule") &&
    lines.includes("triage:target=general:rule=-1:reason=default") &&
    (lines.match(/target=vip-desk/g) ?? []).length === 2,
    `A OK: first-match routing exact across ops, default named, deterministic repeat (${lines.slice(0, 700)} ${r.err.slice(0, 200)})`);
  const ev = routingEvents(sd, "routing-a1");
  check(ev.length === 7 && ev[0].target === "vip-desk" &&
    ev[0].matchedField === "user.tier" && ev[0].matchedOp === "equals" &&
    typeof ev[0].inputHash === "string" && ev[0].inputHash.length === 64 &&
    ev[5].reason === "default" && ev[5].matchedRuleIndex === -1,
    `A OK: routing-routed journaled with target/rule/input hash (${ev.length} events)`);
  const tl = cli(["timeline", "routing-a1", "--state-dir", sd]);
  check(tl.out.includes('routing "triage" -> vip-desk (rule 0)') &&
    tl.out.includes('routing "triage" -> general (default)'),
    `A OK: timeline names the routing in plain words`);
  const list = cli(["routing", "list", "routing-a1", "--name", "triage", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.routing.length === 7 &&
    parsed.routing.every((e: any) => e.name === "triage"),
    `A OK: routing list --name --json queries the decisions`);
  const plain = cli(["routing", "list", "routing-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('routing "triage" -> vip-desk (rule 0)'),
    `A OK: routing list names the target in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "routing-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("no-match RoutingRefusal") && lines.includes("no-match") &&
    lines.includes("empty-rules RoutingRefusal") &&
    lines.includes("oversized-rules RoutingRefusal") &&
    lines.includes("bad-target RoutingRefusal") &&
    lines.includes("bad-field RoutingRefusal") &&
    lines.includes("bad-op RoutingRefusal") &&
    lines.includes("secret-key RoutingRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-target RoutingRefusal") &&
    lines.includes("secret-name RoutingRefusal") &&
    lines.includes("secret-field RoutingRefusal") &&
    lines.includes("unknown-field RoutingRefusal") &&
    lines.includes("clean triage:target=big-orders:rule=1:reason=rule"),
    `B OK: no-match/hostile specs refused named, clean route intact (${lines.slice(0, 1600)})`);
  check(routingEvents(sd, "routing-b1").length === 2,
    `B OK: only the clean routes journaled (${routingEvents(sd, "routing-b1").length})`);
  const d = runMode(sd, "routing-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage RoutingRefusal") &&
    dlines.includes("direct-secret RoutingRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-no-match RoutingRefusal") && dlines.includes("no-match") &&
    dlines.includes("clean triage:target=big-orders") &&
    routingEvents(sd, "routing-b2").length === 2,
    `B OK: direct trap() garbage + no-match get the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "routing-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => routingEvents(sd, "routing-c1").length >= 1 &&
      queueStatus(sd, "routing-c1") === "held",
    60_000, "routed, run held at gate");
  check(saw, `C OK: routed before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "routing-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "routing-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "routing-c1");
  const ev = routingEvents(sd, "routing-c1");
  check(drv2.rc === 0 && queueStatus(sd, "routing-c1") === "done" &&
    String(r.value).includes("kill:yes:triage:target=general:rule=-1:reason=default") &&
    ev.length === 2 && ev[0].target === "vip-desk" && ev[1].target === "general",
    `C OK: SIGKILL cross-shift replay routing exactly once, routes on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "routing-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "routing-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:triage:target=vip-desk:rule=0:reason=rule"),
    `D OK: mock leg — host-owned routing identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
