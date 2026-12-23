#!/usr/bin/env bun
/**
 * Debounce trap (PM sequence 2026-12-23h slice 3).
 *   A. Basic: burst coalesces, quiet flush exact,
 *      max-wait flush exact, late push auto-flushes
 *      the prior burst, forced flush; journal +
 *      timeline + debounce list query.
 *   B. Hostile: bad op, push without value, bad
 *      quiet/max-wait bounds, config drift, early
 *      flush, fields on wrong op, secret name/field,
 *      unknown field refused named DebounceRefusal,
 *      only clean bursts journaled; direct-trap
 *      garbage same.
 *   C. Cross-shift: push, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the push exactly once, burst on.
 *   D. Mock leg: host-owned debounce identical.
 *   DEBOUNCE_WORKDIR=<dir> bun tests/test-debounce.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-debounce.ts");
const WORKDIR = process.env.DEBOUNCE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "debounce-"));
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
function debounceEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["debounce-pushed", "debounce-flushed", "debounce-status"].includes(e.event));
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
  const r = runMode(sd, "debounce-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "debounce-a1") === "done" &&
    lines.includes("keys:push:pending:burst=1:pending=1:values=[]:flushed=[]:reason=null") &&
    lines.includes("keys:push:pending:burst=1:pending=2:values=[]:flushed=[]:reason=null") &&
    lines.includes("keys:status:pending:burst=1:pending=2:values=[]:flushed=[]:reason=null") &&
    lines.includes("keys:flush:flushed:burst=1:pending=0:values=[a,b]:flushed=[]:reason=quiet") &&
    lines.includes("keys:flush:flushed:burst=2:pending=0:values=[c0,c1,c2,c3,c4,c5,c6,c7,c8,c9]:flushed=[]:reason=max-wait") &&
    lines.includes("keys:push:pending:burst=4:pending=1:values=[]:flushed=[x]:reason=null") &&
    lines.includes("keys:flush:flushed:burst=4:pending=0:values=[y]:flushed=[]:reason=forced"),
    `A OK: quiet/max-wait/auto/forced flush exact (${lines.slice(0, 1400)} ${r.err.slice(0, 200)})`);
  const ev = debounceEvents(sd, "debounce-a1");
  check(ev.length === 19 && ev.filter((e) => e.event === "debounce-flushed").length === 4,
    `A OK: debounce-pushed/-flushed/-status journaled (${ev.length} events)`);
  const tl = cli(["timeline", "debounce-a1", "--state-dir", sd]);
  check(tl.out.includes('debounce "keys" pushed pending=1 burst=1') &&
    tl.out.includes('debounce "keys" flushed pending=0 burst=1'),
    `A OK: timeline names the debounce in plain words`);
  const list = cli(["debounce", "list", "debounce-a1", "--name", "keys", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.debounce.length === 19 &&
    parsed.debounce.every((e: any) => e.name === "keys"),
    `A OK: debounce list --name --json queries the bursts`);
  const plain = cli(["debounce", "list", "debounce-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('debounce "keys" flush flushed pending=0 burst=1'),
    `A OK: debounce list names bursts in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "debounce-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op DebounceRefusal") &&
    lines.includes("push-no-value DebounceRefusal") &&
    lines.includes("quiet-zero DebounceRefusal") &&
    lines.includes("maxwait-under-quiet DebounceRefusal") &&
    lines.includes("config-drift DebounceRefusal") && lines.includes("drifts") &&
    lines.includes("flush-early DebounceRefusal") && lines.includes("quiet period") &&
    lines.includes("force-on-push DebounceRefusal") &&
    lines.includes("value-on-flush DebounceRefusal") &&
    lines.includes("flush-nothing DebounceRefusal") &&
    lines.includes("secret-name DebounceRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-field DebounceRefusal") &&
    lines.includes("unknown-field DebounceRefusal") &&
    lines.includes("clean keys:flush:flushed:burst=1:pending=0:values=[a]:flushed=[]:reason=quiet"),
    `B OK: hostile specs refused named, clean burst intact (${lines.slice(0, 2000)})`);
  check(debounceEvents(sd, "debounce-b1").length === 2,
    `B OK: only the clean burst journaled (${debounceEvents(sd, "debounce-b1").length})`);
  const d = runMode(sd, "debounce-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage DebounceRefusal") &&
    dlines.includes("direct-secret DebounceRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-drift DebounceRefusal") &&
    dlines.includes("clean keys:flush:flushed:burst=1:pending=0:values=[a]:flushed=[]:reason=forced") &&
    debounceEvents(sd, "debounce-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "debounce-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => debounceEvents(sd, "debounce-c1").length >= 1 &&
      queueStatus(sd, "debounce-c1") === "held",
    60_000, "pushed, run held at gate");
  check(saw, `C OK: pushed before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "debounce-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "debounce-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "debounce-c1");
  const ev = debounceEvents(sd, "debounce-c1");
  check(drv2.rc === 0 && queueStatus(sd, "debounce-c1") === "done" &&
    String(r.value).includes("kill:yes:keys:flush:flushed:burst=1:pending=0:values=[a,b]:flushed=[]:reason=quiet") &&
    ev.length === 3 && ev[2].event === "debounce-flushed",
    `C OK: SIGKILL cross-shift replay push exactly once, burst on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "debounce-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "debounce-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:keys:flush:flushed:burst=1:pending=0:values=[a,b]:flushed=[]:reason=quiet"),
    `D OK: mock leg — host-owned debounce identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
