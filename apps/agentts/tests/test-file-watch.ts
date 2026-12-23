#!/usr/bin/env bun
/**
 * File-watch trap (PM sequence 2026-12-23e slice 5).
 *   A. Basic: baseline change + expected-hash match +
 *      appearance mid-wait; journal + timeline +
 *      file-watch list.
 *   B. Timeout: bound expires named timeout, polls
 *      bounded (pollMs sleep, no busy-spin), waited
 *      covers the bound.
 *   C. Hostile: timeout neg/over/fraction, poll
 *      zero/over, hash short/upper, both hashes, path
 *      empty/oversized/directory/oversized-file,
 *      secret name+field+path, unknown field refused
 *      named FileWatchRefusal, only clean watch
 *      journaled; direct-trap garbage same.
 *   D. Cross-shift: driver SIGKILLed mid-wait after
 *      file-watch-started; file changes while dead;
 *      restart resumes journaled deadline, change seen,
 *      terminal exactly once.
 *   E. Mock leg: host-owned file-watch identical.
 *   FILE_WATCH_WORKDIR=<dir> bun tests/test-file-watch.ts
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-file-watch.ts");
const WORKDIR = process.env.FILE_WATCH_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "file-watch-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const FAILURES: string[] = [];
let checks = 0;
function check(cond: boolean, msg: string): void {
  checks++;
  if (cond) console.log(msg);
  else { console.log(`FAIL: ${msg}`); FAILURES.push(msg); }
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);
const sha = (s: string): string => crypto.createHash("sha256").update(s).digest("hex");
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
/** Watched files for one leg: path holds "after". */
function filesFor(name: string) {
  const d = path.join(WORKDIR, `${name}-files`);
  fs.mkdirSync(d, { recursive: true });
  const p = path.join(d, "watched.txt");
  fs.writeFileSync(p, "after");
  const p2 = path.join(d, "appears.txt");
  fs.rmSync(p2, { force: true });
  const secretPath = path.join(d, ".env");
  fs.writeFileSync(secretPath, "x");
  const bigPath = path.join(d, "big.bin");
  const fd = fs.openSync(bigPath, "w");
  fs.ftruncateSync(fd, 17 * 1024 * 1024);
  fs.closeSync(fd);
  return {
    path: p, path2: p2, dirPath: d, secretPath, bigPath,
    beforeHash: sha("before"), afterHash: sha("after"),
  };
}
function submit(sd: string, runId: string, mode: string, files: any, opts: { adapter?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold", "--input", JSON.stringify({ mode, label: runId, ...files }),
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
function watchEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("file-watch-"));
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (cond()) return true; await sleep(50); }
  check(false, `timeout waiting for: ${what}`); return false;
}
function runMode(sd: string, runId: string, mode: string, files: any, opts: { adapter?: string } = {}) {
  const s = submit(sd, runId, mode, files, opts);
  const d = drive(sd, opts);
  return { result: result(sd, runId), err: `${s.err} ${d.err}`.trim() };
}

// ---------------------------------------------------------------- A. basic
{
  const sd = stateDirFor("basic");
  const files = filesFor("basic");
  const r = runMode(sd, "file-watch-a1", "basic", files);
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "file-watch-a1") === "done" &&
    lines.includes(`edit:changed:changed=true:timedOut=false:exists=true:hash=${files.afterHash.slice(0, 8)}:prev=${files.beforeHash.slice(0, 8)}:size=5`) &&
    lines.includes(`exact:hash-matched:changed=true:timedOut=false:exists=true:hash=${files.afterHash.slice(0, 8)}`) &&
    lines.includes(`appear:changed:changed=true:timedOut=false:exists=true:hash=${sha("appeared").slice(0, 8)}:prev=null:size=8`),
    `A OK: baseline change + hash-match + appearance (${r.result?.value} ${lines.slice(0, 400)} ${r.err.slice(0, 200)})`);
  const ev = watchEvents(sd, "file-watch-a1");
  check(ev.filter((e) => e.event === "file-watch-started").length === 3 &&
    ev.filter((e) => e.event === "file-watch-changed").length === 3 &&
    ev.filter((e) => e.event === "file-watch-timeout").length === 0 &&
    ev.some((e) => e.event === "file-watch-started" && e.name === "appear" &&
      e.initialExists === false && e.initialHash === null),
    `A OK: starts + changes journaled with initial state (${ev.map((e) => e.event).join(",")})`);
  const tl = cli(["timeline", "file-watch-a1", "--state-dir", sd]);
  check(tl.out.includes('file watch "edit" changed:') &&
    tl.out.includes('file watch "exact" hash-matched:') &&
    tl.out.includes('file watch "appear" waiting on'),
    `A OK: timeline names watches in plain words`);
  const list = cli(["file-watch", "list", "file-watch-a1", "--name", "exact", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.watches.length === 2 &&
    parsed.watches.every((v: any) => v.name === "exact") &&
    parsed.watches.some((v: any) => v.status === "changed" && v.reason === "hash-matched"),
    `A OK: file-watch list --name --json queries the watches`);
}

// ---------------------------------------------------------------- B. timeout
{
  const sd = stateDirFor("timeout");
  const files = filesFor("timeout");
  const t0 = Date.now();
  const r = runMode(sd, "file-watch-b1", "timeout", files);
  const wall = Date.now() - t0;
  const lines = (r.result?.lines ?? []).join("\n");
  const m = lines.match(/still:timeout:changed=false:timedOut=true:exists=true:hash=[0-9a-f]{8}:prev=[0-9a-f]{8}:size=5:polls=(\d+):waited=(\d+)/);
  check(queueStatus(sd, "file-watch-b1") === "done" && !!m &&
    Number(m[1]) >= 2 && Number(m[1]) <= 8 && Number(m[2]) >= 400 &&
    watchEvents(sd, "file-watch-b1").filter((e) => e.event === "file-watch-timeout" && e.reason === "timeout").length === 1,
    `B OK: timeout named, polls bounded no busy-spin (polls=${m?.[1]} waited=${m?.[2]} wall=${wall} value=${r.result?.value})`);
  const tl = cli(["timeline", "file-watch-b1", "--state-dir", sd]);
  check(tl.out.includes('file watch "still" timed out after 400ms'),
    `B OK: timeline names the timeout in plain words`);
  const list = cli(["file-watch", "list", "file-watch-b1", "--state-dir", sd]);
  check(list.rc === 0 && list.out.includes('file watch "still" timed out after 400ms'),
    `B OK: file-watch list names the timeout`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const files = filesFor("hostile");
  const r = runMode(sd, "file-watch-c1", "hostile", files);
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("timeout-neg FileWatchRefusal") &&
    lines.includes("timeout-over FileWatchRefusal") &&
    lines.includes("timeout-fraction FileWatchRefusal") &&
    lines.includes("poll-zero FileWatchRefusal") && lines.includes("never busy-spins") &&
    lines.includes("poll-over FileWatchRefusal") &&
    lines.includes("hash-short FileWatchRefusal") &&
    lines.includes("hash-upper FileWatchRefusal") &&
    lines.includes("both-hashes FileWatchRefusal") && lines.includes("one wait condition") &&
    lines.includes("path-empty FileWatchRefusal") &&
    lines.includes("path-oversized FileWatchRefusal") &&
    lines.includes("path-directory FileWatchRefusal") && lines.includes("not a regular file") &&
    lines.includes("path-oversized-file FileWatchRefusal") &&
    lines.includes("secret-name FileWatchRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-field FileWatchRefusal") &&
    lines.includes("secret-path FileWatchRefusal") &&
    lines.includes("unknown-field FileWatchRefusal") &&
    lines.includes("clean hostile:hash-matched:changed=true"),
    `C OK: hostile specs refused named, clean watch intact (${lines.slice(0, 1200)})`);
  check(watchEvents(sd, "file-watch-c1").filter((e) => e.event === "file-watch-started").length === 1 &&
    watchEvents(sd, "file-watch-c1").filter((e) => e.event === "file-watch-changed").length === 1,
    `C OK: only the clean watch journaled`);
  const d = runMode(sd, "file-watch-c2", "direct-hostile", files);
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage FileWatchRefusal") &&
    dlines.includes("direct-secret FileWatchRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-timeout FileWatchRefusal") &&
    dlines.includes("clean direct:hash-matched:changed=true"),
    `C OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  const files = filesFor("kill");
  // Baseline is "before"; file starts as "before" so the
  // watch actually waits, then changes while driver dead.
  fs.writeFileSync(files.path, "before");
  check(submit(sd, "file-watch-d1", "kill", files).rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => watchEvents(sd, "file-watch-d1").some((e) => e.event === "file-watch-started"),
    60_000, "file-watch-started journaled, wait running");
  check(saw, `D OK: watch started (deadline journaled) before kill`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  fs.writeFileSync(files.path, "after");
  let drv2 = drive(sd);
  if (queueStatus(sd, "file-watch-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "file-watch-d1");
  const ev = watchEvents(sd, "file-watch-d1");
  check(drv2.rc === 0 && queueStatus(sd, "file-watch-d1") === "done" &&
    String(r.value).includes(`kill:kill:changed:changed=true:timedOut=false:exists=true:hash=${files.afterHash.slice(0, 8)}:prev=${files.beforeHash.slice(0, 8)}`) &&
    ev.filter((e) => e.event === "file-watch-started").length === 1 &&
    ev.filter((e) => e.event === "file-watch-changed").length === 1 &&
    ev.filter((e) => e.event === "file-watch-timeout").length === 0,
    `D OK: SIGKILL mid-wait restart resumes deadline, change-while-dead seen, terminal once (rc=${drv2.rc} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const files = filesFor("mock");
  fs.writeFileSync(files.path2, "appeared");
  const r = runMode(sd, "file-watch-e1", "mock", files, { adapter: "mock" });
  check(queueStatus(sd, "file-watch-e1") === "done" &&
    String(r.result?.value).includes("edit:changed:changed=true") &&
    String(r.result?.value).includes("exact:hash-matched:changed=true") &&
    String(r.result?.value).includes("appear:changed:changed=true"),
    `E OK: mock leg — host-owned file-watch identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
