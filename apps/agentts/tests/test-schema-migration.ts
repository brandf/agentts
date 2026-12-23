#!/usr/bin/env bun
/**
 * Schema-migration trap (PM sequence 2026-12-23h slice 7).
 *   A. Basic: versioned chain exact (rename/set/
 *      drop), status, next migration from current;
 *      journal + timeline + schema-migration list.
 *   B. Hostile: bad op, backward migration, missing
 *      step, step gap, version gap, rename/drop
 *      missing key, secret name/state/field, unknown
 *      field refused named SchemaMigrationRefusal,
 *      only clean migrations journaled; direct-trap
 *      garbage same.
 *   C. Cross-shift: migrate, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the migration exactly once, chain on.
 *   D. Mock leg: host-owned schema-migration same.
 *   SCHEMA_MIGRATION_WORKDIR=<dir> bun tests/test-schema-migration.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-schema-migration.ts");
const WORKDIR = process.env.SCHEMA_MIGRATION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "schema-migration-"));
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
function schemaMigrationEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["schema-migration-migrated", "schema-migration-status"].includes(e.event));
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
  const r = runMode(sd, "schema-migration-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "schema-migration-a1") === "done" &&
    lines.includes('user:migrate:migrated:1->3:current=3:state={"fullName":"ada","active":true}:steps=[1->2,2->3]') &&
    lines.includes('user:status:status:null->null:current=3:state={"fullName":"ada","active":true}:steps=[]') &&
    lines.includes('user:migrate:migrated:3->4:current=4:state={"fullName":"ada","active":true,"tier":"pro"}:steps=[3->4]'),
    `A OK: migration chain exact (${lines.slice(0, 1100)} ${r.err.slice(0, 200)})`);
  const ev = schemaMigrationEvents(sd, "schema-migration-a1");
  check(ev.length === 3 && ev[0].event === "schema-migration-migrated" &&
    typeof ev[0].stateHash === "string" && ev[0].stateHash.length === 64,
    `A OK: schema-migration-migrated/-status journaled with state hash (${ev.length} events)`);
  const tl = cli(["timeline", "schema-migration-a1", "--state-dir", sd]);
  check(tl.out.includes('schema-migration "user" migrated 1->3 current=3'),
    `A OK: timeline names the schema-migration in plain words`);
  const list = cli(["schema-migration", "list", "schema-migration-a1", "--name", "user", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.schemaMigration.length === 3 &&
    parsed.schemaMigration.every((e: any) => e.name === "user"),
    `A OK: schema-migration list --name --json queries the chain`);
  const plain = cli(["schema-migration", "list", "schema-migration-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('schema-migration "user" migrate migrated 1->3 current=3'),
    `A OK: schema-migration list names the chain in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "schema-migration-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op SchemaMigrationRefusal") &&
    lines.includes("backward SchemaMigrationRefusal") && lines.includes("backward") &&
    lines.includes("missing-step SchemaMigrationRefusal") && lines.includes("missing step") &&
    lines.includes("step-gap SchemaMigrationRefusal") &&
    lines.includes("version-gap SchemaMigrationRefusal") &&
    lines.includes("rename-missing SchemaMigrationRefusal") &&
    lines.includes("drop-missing SchemaMigrationRefusal") &&
    lines.includes("secret-in-state SchemaMigrationRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name SchemaMigrationRefusal") &&
    lines.includes("secret-field SchemaMigrationRefusal") &&
    lines.includes("unknown-field SchemaMigrationRefusal") &&
    lines.includes("state-on-status SchemaMigrationRefusal") &&
    lines.includes('clean user:migrate:migrated:2->3:current=3:state={"fullName":"ada","active":true}:steps=[2->3]'),
    `B OK: hostile specs refused named, clean migration intact (${lines.slice(0, 2400)})`);
  check(schemaMigrationEvents(sd, "schema-migration-b1").length === 2,
    `B OK: only the clean migrations journaled (${schemaMigrationEvents(sd, "schema-migration-b1").length})`);
  const d = runMode(sd, "schema-migration-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage SchemaMigrationRefusal") &&
    dlines.includes("direct-secret SchemaMigrationRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-backward SchemaMigrationRefusal") &&
    dlines.includes('clean user:status:status:null->null:current=2:state={"fullName":"ada"}:steps=[]') &&
    schemaMigrationEvents(sd, "schema-migration-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "schema-migration-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => schemaMigrationEvents(sd, "schema-migration-c1").length >= 1 &&
      queueStatus(sd, "schema-migration-c1") === "held",
    60_000, "migrated, run held at gate");
  check(saw, `C OK: migrated before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "schema-migration-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "schema-migration-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "schema-migration-c1");
  const ev = schemaMigrationEvents(sd, "schema-migration-c1");
  check(drv2.rc === 0 && queueStatus(sd, "schema-migration-c1") === "done" &&
    String(r.value).includes('kill:yes:user:status:status:null->null:current=3:state={"fullName":"ada","active":true}:steps=[]') &&
    ev.length === 3 && ev[2].currentVersion === 3,
    `C OK: SIGKILL cross-shift replay migration exactly once, chain on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "schema-migration-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "schema-migration-d1") === "done" &&
    String(r.result?.value).includes(
      'mock:user:migrate:migrated:1->3:current=3:state={"fullName":"ada","active":true}:steps=[1->2,2->3]'),
    `D OK: mock leg — host-owned schema-migration identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
