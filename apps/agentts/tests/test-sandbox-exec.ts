#!/usr/bin/env bun
/**
 * Agent sandbox exec (PM sequence 2026-12-23b slice 7).
 *   A. Basic: cwd/HOME confined to sandbox root, declared
 *      env visible, nonzero exit returned, journal+timeline.
 *   B. Caps: wall/output/memory trips throw
 *      SandboxCapExceeded naming the cap, sandbox-cap
 *      journaled, sandbox still usable after.
 *   C. Escape/hostile: cwd ../ and /etc, relative/outside
 *      cmd, secret env, bad caps, direct unknown field
 *      SandboxRefusal nothing run, clean after.
 *   D. Cross-shift: SIGKILL in sandbox slow exec, restart
 *      completes, counter in sandbox root exactly once.
 *   E. Mock leg (real command).
 *   SANDBOX_EXEC_WORKDIR=<dir> bun tests/test-sandbox-exec.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-sandbox-exec.ts");
const WORKDIR = process.env.SANDBOX_EXEC_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-exec-"));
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
function counter(sd: string): string[] {
  const p = path.join(sd, "counter.txt");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
}
function submit(sd: string, runId: string, mode: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold", "--input", JSON.stringify({ mode, counterFile: path.join(sd, "counter.txt"), label: runId }),
    ...(opts.namespace ? ["--namespace", opts.namespace] : []), "--state-dir", sd]);
}
function drive(sd: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli(["queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    ...(opts.namespace ? ["--namespace", opts.namespace] : []), "--state-dir", sd]);
}
function result(sd: string, runId: string, namespace?: string): any {
  const r = cli(["result", runId, ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return { __raw: r.out, __err: r.err, __rc: r.rc }; }
}
function queueStatus(sd: string, runId: string): string | undefined {
  const q = JSON.parse(fs.readFileSync(path.join(sd, "queue.json"), "utf8"));
  const entries = (Array.isArray(q) ? q : q.entries).filter((e: any) => e.runId === runId);
  return entries[entries.length - 1]?.status;
}
function journalEvents(sd: string, runId: string): any[] {
  const p = path.join(sd, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (cond()) return true; await sleep(50); }
  check(false, `timeout waiting for: ${what}`); return false;
}
function runMode(sd: string, runId: string, mode: string, opts: { adapter?: string; namespace?: string } = {}) {
  const s = submit(sd, runId, mode, opts);
  const d = drive(sd, opts);
  return { result: result(sd, runId, opts.namespace), err: `${s.err} ${d.err}`.trim() };
}


// ---------------------------------------------------------------- A. basic
{
  const sd = stateDirFor("basic");
  const r = runMode(sd, "sbx-a1", "basic");
  const root = path.join(sd, "sandbox", "default");
  check(queueStatus(sd, "sbx-a1") === "done" &&
    r.result?.value === "basic:exit0:nonzero3:oops" &&
    String(r.result?.lines?.[0]).includes(`cwd=${root}`) &&
    String(r.result?.lines?.[0]).includes(`home=${root}`) &&
    String(r.result?.lines?.[0]).includes("label=sbx-a1"),
    `A OK: cwd/HOME confined to sandbox root, env declared, nonzero returned (${r.result?.lines?.[0]})`);
  const ev = journalEvents(sd, "sbx-a1").filter((e) => e.event === "sandbox-exec");
  check(ev.length === 2 && ev[0].cmd === "sh" && ev[0].caps.wallMs === 30000,
    `A OK: sandbox-exec journaled cmd+caps+exit`);
  const tl = cli(["timeline", "sbx-a1", "--state-dir", sd]);
  check(tl.out.includes("sandbox exec"), `A OK: timeline names sandbox exec`);
}

// ---------------------------------------------------------------- B. caps
{
  const sd = stateDirFor("caps");
  const r = runMode(sd, "sbx-b1", "caps");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "caps-done" &&
    lines.includes("wall-cap SandboxCapExceeded") && lines.includes("cap wallMs") &&
    lines.includes("output-cap SandboxCapExceeded") && lines.includes("cap maxOutputBytes") &&
    lines.includes("memory-cap SandboxCapExceeded") && lines.includes("cap maxMemoryMb") &&
    lines.includes("alive alive"),
    `B OK: wall/output/memory cap trips named, sandbox usable after (${lines.slice(0, 500)})`);
  const capEv = journalEvents(sd, "sbx-b1").filter((e) => e.event === "sandbox-cap");
  check(capEv.map((e) => e.cap).join(",") === "wallMs,maxOutputBytes,maxMemoryMb",
    `B OK: sandbox-cap journaled per trip (${capEv.map((e) => e.cap).join(",")})`);
}

// ---------------------------------------------------------------- C. escape/hostile
{
  const sd = stateDirFor("escape");
  const r = runMode(sd, "sbx-c1", "escape");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "escape-done" &&
    lines.includes("cwd-dotdot SandboxRefusal") && lines.includes("escape") &&
    lines.includes("cwd-absolute SandboxRefusal") &&
    lines.includes("cmd-relative SandboxRefusal") &&
    lines.includes("cmd-outside SandboxRefusal") &&
    lines.includes("env-secret SandboxRefusal") &&
    lines.includes("bad-caps SandboxRefusal") &&
    lines.includes("direct-unknown-field SandboxRefusal") &&
    lines.includes("clean contained"),
    `C OK: escape/hostile refused named, clean after (${lines.slice(0, 500)})`);
  const ev = journalEvents(sd, "sbx-c1").filter((e) => e.event === "sandbox-exec");
  check(ev.length === 1, `C OK: only clean exec journaled (refusals ran nothing)`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "sbx-d1", "kill").rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  await sleep(4000);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "sbx-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "sbx-d1");
  const sandboxCounter = path.join(sd, "sandbox", "default", "counter.txt");
  const count = fs.existsSync(sandboxCounter)
    ? fs.readFileSync(sandboxCounter, "utf8").split("\n").filter(Boolean).length : 0;
  check(drv2.rc === 0 && queueStatus(sd, "sbx-d1") === "done" &&
    r.value === "kill:slow-done:count1" && count === 1,
    `D OK: restart completes sandbox exec exactly once (value=${r.value} count=${count})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "sbx-e1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "sbx-e1") === "done" && String(r.result?.value).startsWith("basic:exit0"),
    `E OK: mock leg real sandbox command (${r.err.slice(0, 150)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
