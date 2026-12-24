#!/usr/bin/env bun
/**
 * Anti-entropy trap (PM sequence 2026-12-23k slice 4).
 *   A. Basic: record x3, compare, repair, status;
 *      journal + timeline + anti-entropy list.
 *   B. Hostile: bad op, version zero, regression, peer on record, key on compare, secret peer key, secret name/field, unknown field
 *      refused named AntiEntropyRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned anti-entropy same.
 *   ANTI_ENTROPY_WORKDIR=<dir> bun tests/test-anti-entropy.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-anti-entropy.ts");
const WORKDIR = process.env.ANTI_ENTROPY_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "anti-entropy-"));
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
function trapEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["anti-entropy-recorded", "anti-entropy-compared", "anti-entropy-repaired", "anti-entropy-status"].includes(e.event));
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
  const r = runMode(sd, "anti-entropy-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "anti-entropy-a1") === "done" &&
    lines.includes("node:record:recorded:key=alpha:version=1:entries=1:digest=e09556e9:peerDigest=-:pull=-:push=-:divergent=-:repaired=0") &&
    lines.includes("node:record:recorded:key=gamma:version=1:entries=3:digest=86649ce5:peerDigest=-:pull=-:push=-:divergent=-:repaired=0") &&
    lines.includes("node:compare:compared:key=-:version=-:entries=3:digest=86649ce5:peerDigest=316eb125:pull=beta+delta:push=gamma:divergent=3:repaired=0") &&
    lines.includes("node:repair:repaired:key=-:version=-:entries=4:digest=4f8cf4a2:peerDigest=316eb125:pull=-:push=gamma:divergent=1:repaired=2") &&
    lines.includes("node:status:status:key=-:version=-:entries=4:digest=4f8cf4a2:peerDigest=-:pull=-:push=-:divergent=-:repaired=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "anti-entropy-a1");
  check(ev.length === 6,
    `A OK: anti-entropy events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "anti-entropy-a1", "--state-dir", sd]);
  check(tl.out.includes("anti-entropy \"node\" recorded entries=1 digest=e09556e9 divergent=null"),
    `A OK: timeline names the anti-entropy in plain words`);
  const list = cli(["anti-entropy", "list", "anti-entropy-a1", "--name", "node", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.antiEntropy.length === 6 &&
    parsed.antiEntropy.every((e: any) => e.name === "node"),
    `A OK: anti-entropy list --name --json queries records`);
  const plain = cli(["anti-entropy", "list", "anti-entropy-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes("anti-entropy \"node\" record recorded key=alpha entries=1 digest=e09556e9 divergent=null"),
    `A OK: anti-entropy list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "anti-entropy-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op AntiEntropyRefusal") &&
    lines.includes("version-zero AntiEntropyRefusal") &&
    lines.includes("regression AntiEntropyRefusal") &&
    lines.includes("peer-on-record AntiEntropyRefusal") &&
    lines.includes("key-on-compare AntiEntropyRefusal") &&
    lines.includes("secret-peer-key AntiEntropyRefusal") &&
    lines.includes("secret-name AntiEntropyRefusal") &&
    lines.includes("secret-field AntiEntropyRefusal") &&
    lines.includes("unknown-field AntiEntropyRefusal") &&
    lines.includes("secret-named") &&
    lines.includes("clean node:record:recorded:key=alpha:version=1:entries=2:digest=0106379e:peerDigest=-:pull=-:push=-:divergent=-:repaired=0"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "anti-entropy-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "anti-entropy-b1").length})`);
  const d = runMode(sd, "anti-entropy-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage AntiEntropyRefusal") &&
    dlines.includes("direct-secret AntiEntropyRefusal") &&
    dlines.includes("direct-version-garbage AntiEntropyRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean node:status:status:key=-:version=-:entries=1:digest=e09556e9:peerDigest=-:pull=-:push=-:divergent=-:repaired=0") &&
    trapEvents(sd, "anti-entropy-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "anti-entropy-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "anti-entropy-c1").length >= 1 &&
      queueStatus(sd, "anti-entropy-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "anti-entropy-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "anti-entropy-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "anti-entropy-c1");
  const ev = trapEvents(sd, "anti-entropy-c1");
  check(drv2.rc === 0 && queueStatus(sd, "anti-entropy-c1") === "done" &&
    String(r.value).includes("kill:yes:node:compare:compared:key=-:version=-:entries=2:digest=0106379e:peerDigest=0106379e:pull=-:push=-:divergent=0:repaired=0") &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "anti-entropy-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "anti-entropy-d1") === "done" &&
    String(r.result?.value).includes("mock:node:record:recorded:key=alpha:version=1:entries=1:digest=e09556e9:peerDigest=-:pull=-:push=-:divergent=-:repaired=0"),
    `D OK: mock leg — host-owned anti-entropy identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
