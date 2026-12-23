#!/usr/bin/env bun
/**
 * Retrieval trap (PM sequence 2026-12-23d slice 1).
 *   A. Registry: add/list/remove, duplicate/no-cmd/bad-flag
 *      refused named, namespace-scoped, corrupt fails closed.
 *   B. Basic: hits with ids/scores/text, journal
 *      retrieval-done ids+scores only (no query/hit text),
 *      timeline plain words; minScore filters host-side.
 *   C. Cache: second cache:true run is a named cache hit,
 *      retriever command not re-run.
 *   D. Hostile: unknown retriever / empty query / bad
 *      topK/minScore / secret retriever+field / unknown
 *      field refused named RetrievalRefusal, only the clean
 *      retrieval journaled; direct-trap garbage same;
 *      failing/garbage/duplicate-hit retriever throws
 *      RetrievalFailed named.
 *   E. Cross-shift: driver SIGKILLed in slow exec after
 *      retrieval; restart returns the same hits, retriever
 *      ran exactly once, events journaled once.
 *   F. Mock leg: host-owned, identical basic retrieval.
 *   RETRIEVAL_WORKDIR=<dir> bun tests/test-retrieval.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-retrieval.ts");
const WORKDIR = process.env.RETRIEVAL_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "retrieval-"));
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
function submit(sd: string, runId: string, mode: string, opts: { adapter?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold", "--input", JSON.stringify({ mode, label: runId }),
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
function retrievalEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("retrieval-"));
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (cond()) return true; await sleep(50); }
  check(false, `timeout waiting for: ${what}`); return false;
}
function runMode(sd: string, runId: string, mode: string, opts: { adapter?: string } = {}) {
  const s = submit(sd, runId, mode, opts);
  const d = drive(sd, opts);
  return { result: result(sd, runId), err: `${s.err} ${d.err}`.trim() };
}

// Retriever scripts. The counting retriever appends to a
// counter file baked into the script; its hit text carries
// the count so cache/kill legs prove no re-run.
const scripts = stateDirFor("scripts");
const counterFile = path.join(scripts, "count.txt");
function retrieverScript(name: string, body: string): string {
  const p = path.join(scripts, name);
  fs.writeFileSync(p, body); fs.chmodSync(p, 0o755); return p;
}
const docsRetriever = retrieverScript("docs.sh",
  `#!/bin/sh\ncat >/dev/null\nprintf '{"hits":[{"id":"doc-alpha","score":0.9,"text":"alpha body","source":"kb"},{"id":"doc-beta","score":0.4,"text":"beta body"},{"id":"doc-gamma","score":0.7,"text":"gamma body","title":"Gamma"}]}'\n`);
const countingRetriever = retrieverScript("counting.sh",
  `#!/bin/sh\ncat >/dev/null\nprintf 'count\\n' >> "${counterFile}"\nc=$(wc -l < "${counterFile}" | tr -d ' ')\nprintf '{"hits":[{"id":"doc-count","score":0.95,"text":"count=%s"}]}' "$c"\n`);
const downRetriever = retrieverScript("down.sh",
  `#!/bin/sh\ncat >/dev/null\nprintf 'index down\\n' >&2\nexit 3\n`);
const garbageRetriever = retrieverScript("garbage.sh",
  `#!/bin/sh\ncat >/dev/null\nprintf '{"nope":1}'\n`);
const dupesRetriever = retrieverScript("dupes.sh",
  `#!/bin/sh\ncat >/dev/null\nprintf '{"hits":[{"id":"doc-x","score":0.5,"text":"one"},{"id":"doc-x","score":0.6,"text":"two"}]}'\n`);
function registerRetrievers(sd: string): void {
  for (const [name, cmd] of [["docs", docsRetriever], ["counting", countingRetriever],
    ["down", downRetriever], ["garbage", garbageRetriever], ["dupes", dupesRetriever]] as const) {
    const r = cli(["retriever", "add", name, "--cmd", cmd, "--state-dir", sd]);
    if (r.rc !== 0) check(false, `register ${name}: ${r.err}`);
  }
}
function count(): number {
  return fs.existsSync(counterFile)
    ? fs.readFileSync(counterFile, "utf8").split("\n").filter(Boolean).length : 0;
}

// ---------------------------------------------------------------- A. registry
{
  const sd = stateDirFor("registry");
  registerRetrievers(sd);
  const list = cli(["retriever", "list", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.retrievers.length === 5 && parsed.retrievers[0].name === "counting",
    `A OK: retriever list names 5 registered retrievers`);
  const dup = cli(["retriever", "add", "docs", "--cmd", docsRetriever, "--state-dir", sd]);
  check(dup.rc === 1 && dup.err.includes("already exists"), `A OK: duplicate retriever refused named`);
  const noCmd = cli(["retriever", "add", "x-ret", "--state-dir", sd]);
  check(noCmd.rc === 1 && noCmd.err.includes("needs --cmd"), `A OK: add without --cmd refused named`);
  const badFlag = cli(["retriever", "add", "x-ret", "--cmd", docsRetriever, "--bogus", "1", "--state-dir", sd]);
  check(badFlag.rc === 1 && badFlag.err.includes("unknown flag"), `A OK: unknown flag refused named`);
  const rm = cli(["retriever", "remove", "down", "--state-dir", sd]);
  const rmAgain = cli(["retriever", "remove", "down", "--state-dir", sd]);
  check(rm.rc === 0 && rmAgain.rc === 1 && rmAgain.err.includes("no retriever"),
    `A OK: remove works once, second remove refused named`);
  cli(["retriever", "add", "down", "--cmd", downRetriever, "--state-dir", sd]);
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  const crossList = cli(["retriever", "list", "--json", "--namespace", "proj-a", "--state-dir", sd]);
  check(JSON.parse(crossList.out).retrievers.length === 0,
    `A OK: retriever registry is namespace-scoped (proj-a sees none)`);
  const sd2 = stateDirFor("corrupt");
  fs.mkdirSync(path.join(sd2, "retrievers"), { recursive: true });
  fs.writeFileSync(path.join(sd2, "retrievers", "default.json"), "{not json");
  const corrupt = cli(["retriever", "list", "--state-dir", sd2]);
  check(corrupt.rc === 1 && corrupt.err.includes("corrupt"),
    `A OK: corrupt retriever registry fails closed named`);
}

// ---------------------------------------------------------------- B. basic
{
  const sd = stateDirFor("basic"); registerRetrievers(sd);
  const r = runMode(sd, "ret-b1", "basic");
  check(queueStatus(sd, "ret-b1") === "done" &&
    r.result?.value === "basic:hits=doc-alpha@0.9,doc-beta@0.4,doc-gamma@0.7:cache=false:attempts=1:first=alpha body",
    `B OK: retrieval returns hits ids/scores/text (${r.result?.value} ${r.err.slice(0, 200)})`);
  const ev = retrievalEvents(sd, "ret-b1");
  check(ev.length === 1 && ev[0].event === "retrieval-done" &&
    ev[0].retriever === "docs" && ev[0].hitCount === 3 &&
    JSON.stringify(ev[0].hits) === JSON.stringify([
      { id: "doc-alpha", score: 0.9 }, { id: "doc-beta", score: 0.4 },
      { id: "doc-gamma", score: 0.7 }]) &&
    typeof ev[0].queryHash === "string",
    `B OK: retrieval-done journaled with source ids + scores`);
  check(!JSON.stringify(ev).includes("find-ret-b1") && !JSON.stringify(ev).includes("alpha body"),
    `B OK: retrieval events carry no query or hit text (hash + ids/scores only)`);
  const tl = cli(["timeline", "ret-b1", "--state-dir", sd]);
  check(tl.out.includes('retrieval finished — retriever "docs", 3 hit(s): doc-alpha (0.9)'),
    `B OK: timeline names retriever + hits in plain words`);
  const m = runMode(sd, "ret-b2", "minscore");
  check(String(m.result?.value).includes("hits=doc-alpha@0.9,doc-gamma@0.7"),
    `B OK: minScore filters hits host-side (${m.result?.value})`);
}

// ---------------------------------------------------------------- C. cache
{
  const sd = stateDirFor("cache"); registerRetrievers(sd);
  const before = count();
  const r1 = runMode(sd, "ret-c1", "cache");
  const r2 = runMode(sd, "ret-c2", "cache");
  check(String(r1.result?.value).includes("cache=false") &&
    String(r2.result?.value).includes("cache=true:attempts=0") &&
    count() === before + 1,
    `C OK: second cache:true run is a named cache hit, retriever ran once (${r1.result?.value} / ${r2.result?.value})`);
  check(retrievalEvents(sd, "ret-c2")[0]?.cacheHit === true,
    `C OK: cache hit journaled cacheHit:true`);
}

// ---------------------------------------------------------------- D. hostile
{
  const sd = stateDirFor("hostile"); registerRetrievers(sd);
  const r = runMode(sd, "ret-d1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("unknown-retriever RetrievalRefusal") && lines.includes("not registered") &&
    lines.includes("empty-query RetrievalRefusal") &&
    lines.includes("bad-topk RetrievalRefusal") &&
    lines.includes("bad-minscore RetrievalRefusal") &&
    lines.includes("secret-retriever RetrievalRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-field RetrievalRefusal") &&
    lines.includes("unknown-field RetrievalRefusal") &&
    lines.includes("clean hits=doc-alpha@0.9,doc-beta@0.4,doc-gamma@0.7"),
    `D OK: hostile specs refused named, clean retrieval intact (${lines.slice(0, 700)})`);
  check(retrievalEvents(sd, "ret-d1").length === 1,
    `D OK: only the clean retrieval journaled`);
  const d = runMode(sd, "ret-d2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage RetrievalRefusal") &&
    dlines.includes("direct-secret RetrievalRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-topk RetrievalRefusal") &&
    dlines.includes("clean hits=doc-alpha@0.9"),
    `D OK: direct trap() garbage gets the same named refusals`);
  for (const mode of ["fail", "garbage", "dupes"]) {
    const f = runMode(sd, `ret-d-${mode}`, mode);
    const flines = (f.result?.lines ?? []).join("\n");
    check(f.result?.value === `${mode}-caught` &&
      flines.includes("RetrievalFailed") &&
      retrievalEvents(sd, `ret-d-${mode}`).some((e) => e.event === "retrieval-failed"),
      `D OK: ${mode} retriever throws RetrievalFailed named, journaled (${flines.slice(0, 200)})`);
  }
  check((runMode(sd, "ret-d-dupes2", "dupes").result?.lines ?? []).join("\n").includes("repeats"),
    `D OK: duplicate hit id named in the failure`);
}

// ---------------------------------------------------------------- E. kill cross-shift
{
  const sd = stateDirFor("kill"); registerRetrievers(sd);
  const before = count();
  check(submit(sd, "ret-e1", "kill").rc === 0, `E OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => retrievalEvents(sd, "ret-e1").some((e) => e.event === "retrieval-done"),
    60_000, "retrieval done, slow exec running");
  check(saw, `E OK: retrieval journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "ret-e1") !== "done") drv2 = drive(sd);
  const r = result(sd, "ret-e1");
  const ev = retrievalEvents(sd, "ret-e1");
  check(drv2.rc === 0 && queueStatus(sd, "ret-e1") === "done" &&
    String(r.value).startsWith("kill:slow-done:hits=doc-count@0.95") &&
    String(r.value).includes(`first=count=${before + 1}`) &&
    count() === before + 1 &&
    ev.filter((e) => e.event === "retrieval-done").length === 1,
    `E OK: SIGKILL restart returns same hits exactly once, retriever ran once (rc=${drv2.rc} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- F. mock
{
  const sd = stateDirFor("mock"); registerRetrievers(sd);
  const r = runMode(sd, "ret-f1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "ret-f1") === "done" &&
    String(r.result?.value).includes("hits=doc-alpha@0.9"),
    `F OK: mock leg — host-owned retrieval identical (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
