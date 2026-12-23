#!/usr/bin/env bun
/**
 * Fencing trap (PM sequence 2026-12-23h slice 4).
 *   A. Basic: monotonic tokens exact, supersede,
 *      stale write refused named, release, status,
 *      re-acquire higher token; journal + timeline +
 *      fencing list query.
 *   B. Hostile: bad holder/op, write without
 *      token/value, future token, non-holder write,
 *      stale release, fields on wrong op, secret
 *      name/holder/field, unknown field refused
 *      named FencingRefusal, only clean transitions
 *      journaled; direct-trap garbage same.
 *   C. Cross-shift: acquire, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the acquire exactly once, tokens on.
 *   D. Mock leg: host-owned fencing identical.
 *   FENCING_WORKDIR=<dir> bun tests/test-fencing.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-fencing.ts");
const WORKDIR = process.env.FENCING_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "fencing-"));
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
function fencingEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["fencing-acquired", "fencing-written", "fencing-released", "fencing-status"].includes(e.event));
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
  const r = runMode(sd, "fencing-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "fencing-a1") === "done" &&
    lines.includes("db:acquire:alice:acquired:token=1:current=alice:value=null") &&
    lines.includes("db:write:alice:written:token=1:current=alice:value=v1") &&
    lines.includes("db:acquire:bob:acquired:token=2:current=bob:value=null") &&
    lines.includes("stale-write FencingRefusal") && lines.includes("stale fencing token 1") &&
    lines.includes("db:write:bob:written:token=2:current=bob:value=v2") &&
    lines.includes("db:release:bob:released:token=2:current=null:value=null") &&
    lines.includes("db:status:bob:free:token=2:current=null:value=null") &&
    lines.includes("db:acquire:carol:acquired:token=3:current=carol:value=null"),
    `A OK: monotonic tokens exact, stale write named (${lines.slice(0, 1100)} ${r.err.slice(0, 200)})`);
  const ev = fencingEvents(sd, "fencing-a1");
  check(ev.length === 7 && ev[2].token === 2 && ev[6].token === 3,
    `A OK: fencing-acquired/-written/-released/-status journaled (${ev.length} events)`);
  const tl = cli(["timeline", "fencing-a1", "--state-dir", sd]);
  check(tl.out.includes('fencing "db" acquired bob token=2') &&
    tl.out.includes('fencing "db" written bob token=2'),
    `A OK: timeline names the fencing in plain words`);
  const list = cli(["fencing", "list", "fencing-a1", "--name", "db", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.fencing.length === 7 &&
    parsed.fencing.every((e: any) => e.name === "db"),
    `A OK: fencing list --name --json queries the tokens`);
  const plain = cli(["fencing", "list", "fencing-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('fencing "db" acquire bob acquired token=2'),
    `A OK: fencing list names tokens in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "fencing-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-holder FencingRefusal") &&
    lines.includes("bad-op FencingRefusal") &&
    lines.includes("write-no-token FencingRefusal") &&
    lines.includes("write-no-value FencingRefusal") &&
    lines.includes("future-token FencingRefusal") &&
    lines.includes("non-holder-write FencingRefusal") &&
    lines.includes("stale-release FencingRefusal") && lines.includes("stale") &&
    lines.includes("token-on-acquire FencingRefusal") &&
    lines.includes("value-on-release FencingRefusal") &&
    lines.includes("secret-holder FencingRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name FencingRefusal") &&
    lines.includes("secret-field FencingRefusal") &&
    lines.includes("unknown-field FencingRefusal") &&
    lines.includes("clean db:write:bob:written:token=2:current=bob:value=v2"),
    `B OK: hostile specs refused named, clean write intact (${lines.slice(0, 2000)})`);
  check(fencingEvents(sd, "fencing-b1").length === 3,
    `B OK: only the clean transitions journaled (${fencingEvents(sd, "fencing-b1").length})`);
  const d = runMode(sd, "fencing-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage FencingRefusal") &&
    dlines.includes("direct-secret FencingRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-stale-write FencingRefusal") &&
    dlines.includes("clean db:release:bob:released:token=2:current=null:value=null") &&
    fencingEvents(sd, "fencing-b2").length === 3,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "fencing-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => fencingEvents(sd, "fencing-c1").length >= 1 &&
      queueStatus(sd, "fencing-c1") === "held",
    60_000, "acquired, run held at gate");
  check(saw, `C OK: acquired before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "fencing-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "fencing-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "fencing-c1");
  const ev = fencingEvents(sd, "fencing-c1");
  check(drv2.rc === 0 && queueStatus(sd, "fencing-c1") === "done" &&
    String(r.value).includes("kill:yes:db:write:bob:written:token=2:current=bob:value=v2") &&
    ev.length === 3 && ev[2].token === 2,
    `C OK: SIGKILL cross-shift replay acquire exactly once, tokens on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "fencing-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "fencing-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:db:write:bob:written:token=2:current=bob:value=v2"),
    `D OK: mock leg — host-owned fencing identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
