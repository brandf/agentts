#!/usr/bin/env bun
/**
 * Merkle-proof trap (PM sequence 2026-12-23i slice 5).
 *   A. Basic: commit 4 leaves, prove index 2, verify leaf, status;
 *      journal + timeline + merkle-proof list.
 *   B. Hostile: bad op, commit drift, bad index, tampered verify, prove before commit, secret name/leaf/field, unknown field, leaves on status
 *      refused named MerkleProofRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned merkle-proof same.
 *   MERKLE_PROOF_WORKDIR=<dir> bun tests/test-merkle-proof.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-merkle-proof.ts");
const WORKDIR = process.env.MERKLE_PROOF_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "merkle-proof-"));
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
  return journalEvents(sd, runId).filter((e) => ["merkle-proof-committed", "merkle-proof-proved", "merkle-proof-verified", "merkle-proof-status"].includes(e.event));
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
  const r = runMode(sd, "merkle-proof-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "merkle-proof-a1") === "done" &&
    lines.includes("tree:commit:committed:leaves=4:index=null:proof=0:valid=null:root64=true") &&
    lines.includes("tree:prove:proved:leaves=4:index=2:proof=2:valid=null:root64=true") &&
    lines.includes("tree:verify:verified:leaves=4:index=null:proof=2:valid=true:root64=true") &&
    lines.includes("tree:status:status:leaves=4:index=null:proof=0:valid=null:root64=true"),
    `A OK: basic exact (${lines.slice(0, 1100)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "merkle-proof-a1");
  check(ev.length === 4,
    `A OK: merkle-proof events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "merkle-proof-a1", "--state-dir", sd]);
  check(tl.out.includes('merkle-proof "tree" committed leaves=4 valid=null'),
    `A OK: timeline names the merkle-proof in plain words`);
  const list = cli(["merkle-proof", "list", "merkle-proof-a1", "--name", 'tree', "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.merkleProof.length === 4 &&
    parsed.merkleProof.every((e: any) => e.name === 'tree'),
    `A OK: merkle-proof list --name --json queries records`);
  const plain = cli(["merkle-proof", "list", "merkle-proof-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('merkle-proof "tree" commit committed leaves=4 valid=null'),
    `A OK: merkle-proof list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "merkle-proof-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op MerkleProofRefusal") &&
    lines.includes("commit-drift MerkleProofRefusal") &&
    lines.includes("bad-index MerkleProofRefusal") &&
    lines.includes("tampered-verify MerkleProofRefusal") && lines.includes("tampered") &&
    lines.includes("prove-before-commit MerkleProofRefusal") &&
    lines.includes("secret-leaf MerkleProofRefusal") &&
    lines.includes("secret-name MerkleProofRefusal") &&
    lines.includes("secret-field MerkleProofRefusal") && lines.includes("secret-named") &&
    lines.includes("unknown-field MerkleProofRefusal") &&
    lines.includes("leaves-on-status MerkleProofRefusal") &&
    lines.includes("clean tree:prove:proved:leaves=4:index=0:proof=2:valid=null:root64=true"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "merkle-proof-b1").length === 3,
    `B OK: only the clean records journaled (${trapEvents(sd, "merkle-proof-b1").length})`);
  const d = runMode(sd, "merkle-proof-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage MerkleProofRefusal") &&
    dlines.includes("direct-secret MerkleProofRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-tamper MerkleProofRefusal") &&
    dlines.includes("clean tree:status:status:leaves=4:index=null:proof=0:valid=null:root64=true") &&
    trapEvents(sd, "merkle-proof-b2").length === 3,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "merkle-proof-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "merkle-proof-c1").length >= 1 &&
      queueStatus(sd, "merkle-proof-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "merkle-proof-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "merkle-proof-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "merkle-proof-c1");
  const ev = trapEvents(sd, "merkle-proof-c1");
  check(drv2.rc === 0 && queueStatus(sd, "merkle-proof-c1") === "done" &&
    String(r.value).includes("kill:yes:tree:status:status:leaves=4:index=null:proof=0:valid=null:root64=true") &&
    ev.length === 4,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "merkle-proof-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "merkle-proof-d1") === "done" &&
    String(r.result?.value).includes('mock:tree:commit:committed:leaves=4:index=null:proof=0:valid=null:root64=true'),
    `D OK: mock leg — host-owned merkle-proof identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
