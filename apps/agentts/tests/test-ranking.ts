#!/usr/bin/env bun
/**
 * Ranking trap (PM sequence 2026-12-23g slice 4).
 *   A. Basic: desc order exact, stable input-order
 *      tie-break with competition ranks, limit, asc;
 *      journal + timeline + ranking list query.
 *   B. Hostile: empty/duplicate/oversized items,
 *      bad/oversized scores, bad limit/order, secret
 *      name/item/field, unknown field refused named
 *      RankingRefusal, only clean rankings journaled;
 *      direct-trap garbage same.
 *   C. Cross-shift: rank, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, ranks on.
 *   D. Mock leg: host-owned ranking identical.
 *   RANKING_WORKDIR=<dir> bun tests/test-ranking.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-ranking.ts");
const WORKDIR = process.env.RANKING_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "ranking-"));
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
function rankingEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["ranking-ranked"].includes(e.event));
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
  const r = runMode(sd, "ranking-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "ranking-a1") === "done" &&
    lines.includes("board:desc:limit=4:count=4:1:delta=100,2:bravo=90,2:alpha=90,4:charlie=70:tie=input-order") &&
    lines.includes("board:desc:limit=2:count=4:1:delta=100,2:bravo=90:tie=input-order") &&
    lines.includes("board:asc:limit=4:count=4:1:charlie=70,2:bravo=90,2:alpha=90,4:delta=100") &&
    lines.includes("board:desc:limit=2:count=2:1:foxtrot=0,2:echo=-1"),
    `A OK: ranking order/ties/limit/asc exact (${lines.slice(0, 900)} ${r.err.slice(0, 200)})`);
  const ev = rankingEvents(sd, "ranking-a1");
  check(ev.length === 4 && ev[0].ranked[0].name === "delta" &&
    ev[0].ranked[1].rank === 2 && ev[0].ranked[2].rank === 2 &&
    ev[0].ranked[3].rank === 4 && ev[0].tieBreak === "input-order" &&
    typeof ev[0].rankingHash === "string" && ev[0].rankingHash.length === 64,
    `A OK: ranking-ranked journaled with ranked list + hash (${ev.length} events)`);
  const tl = cli(["timeline", "ranking-a1", "--state-dir", sd]);
  check(tl.out.includes('ranking "board" 1:delta=100 2:bravo=90 2:alpha=90 4:charlie=70'),
    `A OK: timeline names the ranking in plain words`);
  const list = cli(["ranking", "list", "ranking-a1", "--name", "board", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.ranking.length === 4 &&
    parsed.ranking.every((e: any) => e.name === "board"),
    `A OK: ranking list --name --json queries the rankings`);
  const plain = cli(["ranking", "list", "ranking-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('ranking "board" 1:delta=100 2:bravo=90 2:alpha=90 4:charlie=70'),
    `A OK: ranking list names the order in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "ranking-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("empty-items RankingRefusal") &&
    lines.includes("duplicate-item RankingRefusal") &&
    lines.includes("oversized-items RankingRefusal") &&
    lines.includes("bad-score RankingRefusal") &&
    lines.includes("oversized-score RankingRefusal") &&
    lines.includes("limit-zero RankingRefusal") &&
    lines.includes("limit-over RankingRefusal") &&
    lines.includes("bad-order RankingRefusal") &&
    lines.includes("secret-item RankingRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name RankingRefusal") &&
    lines.includes("secret-field RankingRefusal") &&
    lines.includes("unknown-field RankingRefusal") &&
    lines.includes("clean board:desc:limit=1:count=4:1:delta=100"),
    `B OK: hostile specs refused named, clean ranking intact (${lines.slice(0, 1800)})`);
  check(rankingEvents(sd, "ranking-b1").length === 2,
    `B OK: only the clean rankings journaled (${rankingEvents(sd, "ranking-b1").length})`);
  const d = runMode(sd, "ranking-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage RankingRefusal") &&
    dlines.includes("direct-secret RankingRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-nan JsonBoundaryError") &&
    dlines.includes("clean board:desc:limit=1:count=4:1:delta=100") &&
    rankingEvents(sd, "ranking-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "ranking-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => rankingEvents(sd, "ranking-c1").length >= 1 &&
      queueStatus(sd, "ranking-c1") === "held",
    60_000, "ranked, run held at gate");
  check(saw, `C OK: ranked before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "ranking-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "ranking-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "ranking-c1");
  const ev = rankingEvents(sd, "ranking-c1");
  check(drv2.rc === 0 && queueStatus(sd, "ranking-c1") === "done" &&
    String(r.value).includes("kill:yes:board:desc:limit=2:count=2:1:foxtrot=9,2:echo=5") &&
    ev.length === 2 && ev[0].ranked[0].name === "delta",
    `C OK: SIGKILL cross-shift replay ranking exactly once, ranks on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "ranking-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "ranking-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:board:desc:limit=4:count=4:1:delta=100,2:bravo=90,2:alpha=90,4:charlie=70"),
    `D OK: mock leg — host-owned ranking identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
