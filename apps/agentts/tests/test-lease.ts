#!/usr/bin/env bun
/**
 * Lease trap (PM sequence 2026-12-23f slice 1).
 *   A. Basic: acquire/renew/status/release exact,
 *      short-ttl expiry then reclaim naming the
 *      previous holder; journal + timeline + lease
 *      list query.
 *   B. Hostile: holder conflict, re-acquire own,
 *      renew/release by non-holder, renew free/
 *      expired, bad holder/action/ttl, secret
 *      holder+name+field, unknown field refused
 *      named LeaseRefusal, only clean transitions
 *      journaled; direct-trap garbage same.
 *   C. Cross-shift: acquire, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays acquire exactly once, renews,
 *      releases.
 *   D. Mock leg: host-owned lease identical.
 *   LEASE_WORKDIR=<dir> bun tests/test-lease.ts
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
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-lease.ts");
const WORKDIR = process.env.LEASE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "lease-"));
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
function leaseEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["lease-acquired","lease-renewed","lease-released","lease-status"].includes(e.event));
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
  const r = runMode(sd, "lease-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "lease-a1") === "done" &&
    lines.includes("deploy:acquire:status=held:holder=alice:ttl=60000:prev=null:reclaimed=null:span=60000") &&
    lines.includes("deploy:renew:status=held:holder=alice:ttl=120000") &&
    lines.includes("deploy:status:status=held:holder=alice") &&
    lines.includes("deploy:release:status=released:holder=null") &&
    lines.includes("deploy:acquire:status=held:holder=bob:ttl=100") &&
    lines.includes("deploy:acquire:status=held:holder=carol:ttl=60000:prev=bob:reclaimed=bob:span=60000"),
    `A OK: acquire/renew/status/release exact, expired lease reclaimed naming bob (${r.result?.value} ${lines.slice(0, 600)} ${r.err.slice(0, 200)})`);
  const ev = leaseEvents(sd, "lease-a1");
  check(ev.length === 6 &&
    ev[5].event === "lease-acquired" && ev[5].reclaimedFrom === "bob" &&
    ev[5].expiresAtMs - ev[5].acquiredAtMs === 60000,
    `A OK: lease transitions journaled with holder/expiry (${ev.length} events)`);
  const tl = cli(["timeline", "lease-a1", "--state-dir", sd]);
  check(tl.out.includes('lease "deploy" acquired holder=carol reclaimed from "bob"'),
    `A OK: timeline names the lease reclaim in plain words`);
  const list = cli(["lease", "list", "lease-a1", "--name", "deploy", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.lease.length === 6 &&
    parsed.lease.every((e: any) => e.name === "deploy") &&
    parsed.lease[5].holder === "carol",
    `A OK: lease list --name --json queries the transitions`);
  const plain = cli(["lease", "list", "lease-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('lease "deploy" lease-acquired holder=carol') &&
    plain.out.includes('reclaimed from "bob"'),
    `A OK: lease list names holder/reclaim in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "lease-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("conflict LeaseRefusal") && lines.includes("holder conflict") &&
    lines.includes("reacquire-own LeaseRefusal") &&
    lines.includes("renew-nonholder LeaseRefusal") && lines.includes("only the holder renews") &&
    lines.includes("release-nonholder LeaseRefusal") &&
    lines.includes("renew-free LeaseRefusal") &&
    lines.includes("bad-holder LeaseRefusal") &&
    lines.includes("bad-action LeaseRefusal") &&
    lines.includes("ttl-small LeaseRefusal") &&
    lines.includes("ttl-on-release LeaseRefusal") &&
    lines.includes("secret-holder LeaseRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name LeaseRefusal") &&
    lines.includes("secret-field LeaseRefusal") &&
    lines.includes("unknown-field LeaseRefusal") &&
    lines.includes("renew-expired LeaseRefusal") && lines.includes("must be re-acquired") &&
    lines.includes("clean deploy:release:status=released"),
    `B OK: conflict/non-holder/expired/hostile specs refused named, clean release intact (${lines.slice(0, 1600)})`);
  check(leaseEvents(sd, "lease-b1").length === 3,
    `B OK: only the clean transitions journaled (${leaseEvents(sd, "lease-b1").length})`);
  const d = runMode(sd, "lease-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage LeaseRefusal") &&
    dlines.includes("direct-secret LeaseRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-conflict LeaseRefusal") && dlines.includes("holder conflict") &&
    dlines.includes("clean deploy:release:status=released") &&
    leaseEvents(sd, "lease-b2").length === 2,
    `B OK: direct trap() garbage + conflict get the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "lease-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => leaseEvents(sd, "lease-c1").length >= 1 &&
      queueStatus(sd, "lease-c1") === "held",
    60_000, "lease acquired, run held at gate");
  check(saw, `C OK: lease acquired before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "lease-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "lease-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "lease-c1");
  const ev = leaseEvents(sd, "lease-c1");
  check(drv2.rc === 0 && queueStatus(sd, "lease-c1") === "done" &&
    String(r.value).includes("kill:yes:deploy:release:status=released") &&
    ev.length === 3 &&
    ev.filter((e) => e.event === "lease-acquired").length === 1 &&
    ev.filter((e) => e.event === "lease-renewed").length === 1,
    `C OK: SIGKILL cross-shift replay acquires exactly once, renews + releases after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "lease-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "lease-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:deploy:acquire:status=held:holder=carol:ttl=60000:prev=bob:reclaimed=bob"),
    `D OK: mock leg — host-owned lease identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
