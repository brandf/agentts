#!/usr/bin/env bun
/**
 * Lineage trap (PM sequence 2026-12-23e slice 7).
 *   A. Basic + query: raw->cleaned->features,
 *      [features,labels]->model; ancestors of model
 *      and descendants of raw exact, query-only and
 *      idempotent re-record add no edges; journal +
 *      timeline + lineage list [--node] query;
 *      unknown --node refused named.
 *   B. Hostile: cycle (incl. atomic multi-input),
 *      self-loop, duplicate/oversized/non-array
 *      inputs, bad node names, secret node+name+
 *      field, unknown field, unknown query refused
 *      named LineageRefusal, only clean records
 *      journaled, graph exact after; direct-trap
 *      garbage + cycle same.
 *   C. Cross-shift: record a->b, b->c, park at a
 *      gate; driver SIGKILLed; gate answered while
 *      dead; restart replays edges exactly once,
 *      records c->d, ancestors of d exact.
 *   D. Mock leg: host-owned lineage identical.
 *   LINEAGE_WORKDIR=<dir> bun tests/test-lineage.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-lineage.ts");
const WORKDIR = process.env.LINEAGE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "lineage-"));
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
function lineageEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => e.event === "lineage-recorded");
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

// ---------------------------------------------------------------- A. basic + query
{
  const sd = stateDirFor("basic");
  const r = runMode(sd, "lineage-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "lineage-a1") === "done" &&
    lines.includes("prov:out=model:recorded=[features->model,labels->model]:edges=4:nodes=5:query=model:anc=[cleaned,features,labels,raw]:desc=[]") &&
    lines.includes("prov:out=raw:recorded=[]:edges=4:nodes=5:query=raw:anc=[]:desc=[cleaned,features,model]") &&
    lines.includes("prov:out=model:recorded=[]:edges=4"),
    `A OK: edges recorded, ancestors/descendants exact, query-only + idempotent re-record add none (${r.result?.value} ${lines.slice(0, 500)} ${r.err.slice(0, 200)})`);
  const ev = lineageEvents(sd, "lineage-a1");
  check(ev.length === 5 &&
    ev[2].edgeCount === 4 && ev[2].nodeCount === 5 &&
    JSON.stringify(ev[2].ancestors) === JSON.stringify(["cleaned", "features", "labels", "raw"]),
    `A OK: lineage-recorded journaled per call with graph snapshot (${ev.length} events)`);
  const tl = cli(["timeline", "lineage-a1", "--state-dir", sd]);
  check(tl.out.includes('lineage "prov" recorded "features" -> "model", "labels" -> "model"') &&
    tl.out.includes('ancestors of "model": [cleaned, features, labels, raw]'),
    `A OK: timeline names the provenance in plain words`);
  const list = cli(["lineage", "list", "lineage-a1", "--name", "prov", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.lineage.length === 5 &&
    parsed.lineage.every((e: any) => e.name === "prov" && e.status === "recorded"),
    `A OK: lineage list --name --json queries the records`);
  const q = cli(["lineage", "list", "lineage-a1", "--node", "model", "--json", "--state-dir", sd]);
  const qp = JSON.parse(q.out);
  check(q.rc === 0 && qp.lineage.length === 1 &&
    qp.lineage[0].status === "query" && qp.lineage[0].node === "model" &&
    JSON.stringify(qp.lineage[0].ancestors) ===
      JSON.stringify(["cleaned", "features", "labels", "raw"]) &&
    qp.lineage[0].edgeCount === 4,
    `A OK: lineage list --node model queries ancestors from the recorded graph`);
  const q2 = cli(["lineage", "list", "lineage-a1", "--node", "raw", "--state-dir", sd]);
  check(q2.rc === 0 && q2.out.includes(
    'lineage "prov" node "raw": ancestors [], descendants [cleaned, features, model]'),
    `A OK: lineage list --node raw names descendants in plain words`);
  const bad = cli(["lineage", "list", "lineage-a1", "--node", "never-recorded", "--state-dir", sd]);
  check(bad.rc === 1 && `${bad.out} ${bad.err}`.includes("never-recorded") &&
    `${bad.out} ${bad.err}`.includes("not in any recorded lineage graph"),
    `A OK: unknown --node refused named (rc=${bad.rc})`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "lineage-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("cycle LineageRefusal") && lines.includes("would close a cycle") &&
    lines.includes("cycle-atomic LineageRefusal") &&
    lines.includes("self-loop LineageRefusal") && lines.includes("self-loop is a cycle") &&
    lines.includes("duplicate-input LineageRefusal") &&
    lines.includes("inputs-oversized LineageRefusal") &&
    lines.includes("inputs-nonarray LineageRefusal") &&
    lines.includes("bad-input-node LineageRefusal") &&
    lines.includes("bad-output-node LineageRefusal") &&
    lines.includes("secret-node LineageRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name LineageRefusal") &&
    lines.includes("secret-field LineageRefusal") &&
    lines.includes("unknown-field LineageRefusal") &&
    lines.includes("unknown-query LineageRefusal") &&
    lines.includes("clean prov:out=report:recorded=[model->report]:edges=3:nodes=4:query=report:anc=[cleaned,model,raw]"),
    `B OK: cycle/self-loop/hostile specs refused named, clean record intact, atomic refusal recorded nothing (${lines.slice(0, 1600)})`);
  check(lineageEvents(sd, "lineage-b1").length === 3,
    `B OK: only the clean records journaled (${lineageEvents(sd, "lineage-b1").length})`);
  const d = runMode(sd, "lineage-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage LineageRefusal") &&
    dlines.includes("direct-secret LineageRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-cycle LineageRefusal") && dlines.includes("would close a cycle") &&
    dlines.includes("direct-self-loop LineageRefusal") &&
    dlines.includes("clean prov:out=model:recorded=[cleaned->model]:edges=2") &&
    lineageEvents(sd, "lineage-b2").length === 2,
    `B OK: direct trap() garbage + cycle get the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "lineage-c1", "kill").rc === 0,
    `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => lineageEvents(sd, "lineage-c1").length >= 2 &&
      queueStatus(sd, "lineage-c1") === "held",
    60_000, "a->b, b->c recorded, run held at gate");
  check(saw, `C OK: edges recorded before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "lineage-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "lineage-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "lineage-c1");
  const ev = lineageEvents(sd, "lineage-c1");
  check(drv2.rc === 0 && queueStatus(sd, "lineage-c1") === "done" &&
    String(r.value).includes("kill:yes:prov:out=d:recorded=[c->d]:edges=3:nodes=4:query=d:anc=[a,b,c]:desc=[]") &&
    ev.length === 3 &&
    ev.filter((e) => JSON.stringify(e.recorded) === JSON.stringify([{ from: "a", to: "b" }])).length === 1 &&
    ev.filter((e) => JSON.stringify(e.recorded) === JSON.stringify([{ from: "b", to: "c" }])).length === 1,
    `C OK: SIGKILL cross-shift replay records edges exactly once, c->d after gate, ancestors exact (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "lineage-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "lineage-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:prov:out=model:recorded=[features->model,labels->model]:edges=4:nodes=5:query=model:anc=[cleaned,features,labels,raw]"),
    `D OK: mock leg — host-owned lineage identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
