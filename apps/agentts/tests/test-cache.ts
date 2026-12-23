#!/usr/bin/env bun
/**
 * Cache trap (PM sequence 2026-12-23h slice 1).
 *   A. Basic: set/get hit exact, TTL expiry boundary
 *      named expired, re-set new version, invalidate
 *      exact, miss/status named; journal + timeline +
 *      cache list query.
 *   B. Hostile: bad key/op, set without value, bad
 *      ttl/version, stale version, fields on get,
 *      invalidate-missing, secret name/key/field/
 *      value, unknown field refused named
 *      CacheRefusal, only clean entries journaled;
 *      direct-trap garbage same.
 *   C. Cross-shift: set, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the set exactly once, cache on.
 *   D. Mock leg: host-owned cache identical.
 *   CACHE_WORKDIR=<dir> bun tests/test-cache.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-cache.ts");
const WORKDIR = process.env.CACHE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "cache-"));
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
function cacheEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["cache-set", "cache-hit", "cache-miss", "cache-expired", "cache-invalidated", "cache-status"].includes(e.event));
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
  const r = runMode(sd, "cache-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "cache-a1") === "done" &&
    lines.includes('cache:user-1:set:stored:v=1:value={"plan":"pro"}') &&
    lines.includes('cache:user-1:get:hit:v=1:value={"plan":"pro"}') &&
    lines.includes("cache:user-1:get:expired:v=1:value=null") &&
    lines.includes('cache:user-1:set:stored:v=2:value={"plan":"team"}') &&
    lines.includes('cache:user-1:get:hit:v=2:value={"plan":"team"}') &&
    lines.includes("cache:user-1:invalidate:invalidated:v=2:value=null") &&
    lines.includes("cache:user-1:get:miss:v=null:value=null") &&
    lines.includes("cache:user-1:status:missing:v=null:value=null"),
    `A OK: set/hit/expired/re-set/invalidate/miss exact (${lines.slice(0, 1100)} ${r.err.slice(0, 200)})`);
  const ev = cacheEvents(sd, "cache-a1");
  check(ev.length === 8 && ev[2].event === "cache-expired" && ev[4].version === 2,
    `A OK: cache-set/-hit/-expired/-invalidated/-miss/-status journaled (${ev.length} events)`);
  const tl = cli(["timeline", "cache-a1", "--state-dir", sd]);
  check(tl.out.includes('cache "cache" user-1 set stored version=1') &&
    tl.out.includes('cache "cache" user-1 expired expired version=1'),
    `A OK: timeline names the cache in plain words`);
  const list = cli(["cache", "list", "cache-a1", "--name", "cache", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.cache.length === 8 &&
    parsed.cache.every((e: any) => e.name === "cache"),
    `A OK: cache list --name --json queries the entries`);
  const plain = cli(["cache", "list", "cache-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('cache "cache" user-1 get hit version=1'),
    `A OK: cache list names entries in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "cache-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-key CacheRefusal") &&
    lines.includes("bad-op CacheRefusal") &&
    lines.includes("set-no-value CacheRefusal") &&
    lines.includes("ttl-zero CacheRefusal") &&
    lines.includes("ttl-oversized CacheRefusal") &&
    lines.includes("stale-version CacheRefusal") && lines.includes("stale") &&
    lines.includes("version-zero CacheRefusal") &&
    lines.includes("get-with-value CacheRefusal") &&
    lines.includes("invalidate-missing CacheRefusal") &&
    lines.includes("secret-key CacheRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name CacheRefusal") &&
    lines.includes("secret-field CacheRefusal") &&
    lines.includes("secret-in-value CacheRefusal") &&
    lines.includes("unknown-field CacheRefusal") &&
    lines.includes('clean cache:user-1:get:hit:v=1:value={"plan":"pro"}'),
    `B OK: hostile specs refused named, clean entry intact (${lines.slice(0, 2000)})`);
  check(cacheEvents(sd, "cache-b1").length === 2,
    `B OK: only the clean entries journaled (${cacheEvents(sd, "cache-b1").length})`);
  const d = runMode(sd, "cache-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage CacheRefusal") &&
    dlines.includes("direct-secret CacheRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-stale CacheRefusal") &&
    dlines.includes("clean cache:user-1:invalidate:invalidated:v=1") &&
    cacheEvents(sd, "cache-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "cache-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => cacheEvents(sd, "cache-c1").length >= 1 &&
      queueStatus(sd, "cache-c1") === "held",
    60_000, "entry set, run held at gate");
  check(saw, `C OK: entry set before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "cache-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "cache-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "cache-c1");
  const ev = cacheEvents(sd, "cache-c1");
  check(drv2.rc === 0 && queueStatus(sd, "cache-c1") === "done" &&
    String(r.value).includes('kill:yes:cache:user-1:get:hit:v=2:value={"plan":"team"}') &&
    ev.length === 4 && ev[3].version === 2,
    `C OK: SIGKILL cross-shift replay set exactly once, cache on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "cache-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "cache-d1") === "done" &&
    String(r.result?.value).includes(
      'mock:cache:user-1:get:expired:v=1:value=null'),
    `D OK: mock leg — host-owned cache identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
