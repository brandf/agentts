#!/usr/bin/env bun
/**
 * Outbox trap (PM sequence 2026-12-23h slice 5).
 *   A. Basic: publish/pending/ack exact, unacked
 *      redelivered, acked never republished,
 *      duplicate publish named; journal + timeline +
 *      outbox list query.
 *   B. Hostile: bad id/op, publish without payload,
 *      payload conflict, ack unknown/double, fields
 *      on wrong op, secret name/id/field, unknown
 *      field refused named OutboxRefusal, only clean
 *      messages journaled; direct-trap garbage same.
 *   C. Cross-shift: publish, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the publish exactly once, pending
 *      redelivers, ack on.
 *   D. Mock leg: host-owned outbox identical.
 *   OUTBOX_WORKDIR=<dir> bun tests/test-outbox.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-outbox.ts");
const WORKDIR = process.env.OUTBOX_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "outbox-"));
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
function outboxEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["outbox-published", "outbox-acked", "outbox-pending", "outbox-duplicate", "outbox-status"].includes(e.event));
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
  const r = runMode(sd, "outbox-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "outbox-a1") === "done" &&
    lines.includes("mail:publish:m1:published:pending=[m1]:published=1:acked=0") &&
    lines.includes("mail:publish:m2:published:pending=[m1,m2]:published=2:acked=0") &&
    lines.includes("mail:pending:null:pending:pending=[m1,m2]:published=2:acked=0") &&
    lines.includes("mail:ack:m1:acked:pending=[m2]:published=2:acked=1") &&
    lines.includes("mail:pending:null:pending:pending=[m2]:published=2:acked=1") &&
    lines.includes("republish-acked OutboxRefusal") && lines.includes("never republished") &&
    lines.includes("mail:publish:m2:already-published:pending=[m2]:published=2:acked=1") &&
    lines.includes("mail:ack:m2:acked:pending=[]:published=2:acked=2") &&
    lines.includes("mail:status:null:status:pending=[]:published=2:acked=2"),
    `A OK: publish/ack exact, unacked redelivered, acked never republished (${lines.slice(0, 1400)} ${r.err.slice(0, 200)})`);
  const ev = outboxEvents(sd, "outbox-a1");
  check(ev.length === 8 && ev[5].event === "outbox-duplicate" && ev[7].acked === 2,
    `A OK: outbox-published/-acked/-pending/-duplicate/-status journaled (${ev.length} events)`);
  const tl = cli(["timeline", "outbox-a1", "--state-dir", sd]);
  check(tl.out.includes('outbox "mail" published m1 pending=1') &&
    tl.out.includes('outbox "mail" acked m1 pending=1'),
    `A OK: timeline names the outbox in plain words`);
  const list = cli(["outbox", "list", "outbox-a1", "--name", "mail", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.outbox.length === 8 &&
    parsed.outbox.every((e: any) => e.name === "mail"),
    `A OK: outbox list --name --json queries the messages`);
  const plain = cli(["outbox", "list", "outbox-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('outbox "mail" ack m1 acked pending=1'),
    `A OK: outbox list names messages in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "outbox-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-id OutboxRefusal") &&
    lines.includes("bad-op OutboxRefusal") &&
    lines.includes("publish-no-payload OutboxRefusal") &&
    lines.includes("publish-conflict OutboxRefusal") && lines.includes("conflict") &&
    lines.includes("ack-unknown OutboxRefusal") &&
    lines.includes("double-ack OutboxRefusal") &&
    lines.includes("payload-on-ack OutboxRefusal") &&
    lines.includes("id-on-pending OutboxRefusal") &&
    lines.includes("secret-id OutboxRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name OutboxRefusal") &&
    lines.includes("secret-field OutboxRefusal") &&
    lines.includes("unknown-field OutboxRefusal") &&
    lines.includes("clean mail:publish:m2:published:pending=[m2]:published=2:acked=1"),
    `B OK: hostile specs refused named, clean publish intact (${lines.slice(0, 2000)})`);
  check(outboxEvents(sd, "outbox-b1").length === 3,
    `B OK: only the clean messages journaled (${outboxEvents(sd, "outbox-b1").length})`);
  const d = runMode(sd, "outbox-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage OutboxRefusal") &&
    dlines.includes("direct-secret OutboxRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-ack-unknown OutboxRefusal") &&
    dlines.includes("clean mail:ack:m1:acked:pending=[]:published=1:acked=1") &&
    outboxEvents(sd, "outbox-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "outbox-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => outboxEvents(sd, "outbox-c1").length >= 1 &&
      queueStatus(sd, "outbox-c1") === "held",
    60_000, "published, run held at gate");
  check(saw, `C OK: published before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "outbox-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "outbox-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "outbox-c1");
  const ev = outboxEvents(sd, "outbox-c1");
  check(drv2.rc === 0 && queueStatus(sd, "outbox-c1") === "done" &&
    String(r.value).includes("kill:yes:mail:status:null:status:pending=[]:published=1:acked=1") &&
    ev.length === 4 && ev[1].event === "outbox-pending",
    `C OK: SIGKILL cross-shift replay publish exactly once, pending redelivers after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "outbox-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "outbox-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:mail:pending:null:pending:pending=[m1,m2]:published=2:acked=0"),
    `D OK: mock leg — host-owned outbox identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
