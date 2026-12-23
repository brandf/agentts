#!/usr/bin/env bun
/**
 * Reflection trap (PM sequence 2026-12-23e slice 4).
 *   A. Basic: rounds journaled with critique/score,
 *      accept stops named, later round settled-refused,
 *      independent loop accepts; journal + timeline +
 *      reflection list.
 *   B. Max-rounds: revise to the bound stops named
 *      max-rounds, settled call refuses named.
 *   C. Hostile: maxRounds zero/over/fraction, round
 *      zero/skip/over-bound, bad verdict, revise without
 *      critique, oversized critique, score over/fraction,
 *      secret name+field, unknown field, repeat, skip,
 *      maxRounds drift refused named ReflectionRefusal,
 *      only clean rounds journaled; direct-trap garbage
 *      same.
 *   D. Cross-shift: driver SIGKILLed in slow exec after
 *      two rounds; restart third round accepts, bound
 *      exact, each round exactly once.
 *   E. Mock leg: host-owned reflection identical.
 *   REFLECTION_WORKDIR=<dir> bun tests/test-reflection.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-reflection.ts");
const WORKDIR = process.env.REFLECTION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "reflection-"));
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
function submit(sd: string, runId: string, mode: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold", "--input", JSON.stringify({ mode, label: runId }),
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
  const raw = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  return raw.split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
function reflectionEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("reflection-"));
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
  const r = runMode(sd, "reflection-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "reflection-a1") === "done" &&
    String(r.result?.value).includes("draft:round=3/3:accept:score=95:used=3:rem=0:stopped=true:accepted=true:exhausted=false:accepted:next=null") &&
    lines.includes("draft:round=1/3:revise:score=40:used=1:rem=2:stopped=false:accepted=false:exhausted=false:continue:next=2") &&
    lines.includes("draft:round=2/3:revise:score=70:used=2:rem=1") &&
    lines.includes("after-accept ReflectionRefusal") && lines.includes("already stopped") &&
    lines.includes("solo:round=1/1:accept:score=100:used=1:rem=0:stopped=true:accepted=true"),
    `A OK: accept stops named, later round refused (${r.result?.value} ${lines.slice(0, 400)} ${r.err.slice(0, 200)})`);
  const ev = reflectionEvents(sd, "reflection-a1");
  check(ev.filter((e) => e.event === "reflection-round" && e.name === "draft").length === 3 &&
    ev.filter((e) => e.event === "reflection-accepted").length === 2 &&
    ev.filter((e) => e.event === "reflection-exhausted").length === 0 &&
    ev.some((e) => e.event === "reflection-round" && e.round === 1 &&
      e.verdict === "revise" && e.critique === "opening is muddy" && e.score === 40),
    `A OK: rounds + accepts journaled with critique/score (${ev.map((e) => e.event).join(",")})`);
  const tl = cli(["timeline", "reflection-a1", "--state-dir", sd]);
  check(tl.out.includes('reflection "draft" round 1 of 3: revise (score 40) — 2 rounds left') &&
    tl.out.includes('reflection "draft" accepted on round 3 of 3 — stopped (accepted)'),
    `A OK: timeline names rounds + accept stop in plain words`);
  const list = cli(["reflection", "list", "reflection-a1", "--name", "draft", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.rounds.length === 4 &&
    parsed.rounds.every((v: any) => v.name === "draft") &&
    parsed.rounds.some((v: any) => v.status === "accepted" && v.round === 3),
    `A OK: reflection list --name --json queries the rounds`);
}

// ---------------------------------------------------------------- B. max-rounds
{
  const sd = stateDirFor("max-rounds");
  const r = runMode(sd, "reflection-b1", "max-rounds");
  const lines = (r.result?.lines ?? []).join("\n");
  check(String(r.result?.value).includes("stuck:round=2/2:revise:score=35:used=2:rem=0:stopped=true:accepted=false:exhausted=true:max-rounds:next=null") &&
    lines.includes("after-max ReflectionRefusal") && lines.includes("already stopped") &&
    reflectionEvents(sd, "reflection-b1").filter((e) => e.event === "reflection-exhausted" && e.reason === "max-rounds").length === 1 &&
    reflectionEvents(sd, "reflection-b1").filter((e) => e.event === "reflection-round").length === 2,
    `B OK: max-rounds stops named, settled refused (${r.result?.value})`);
  const tl = cli(["timeline", "reflection-b1", "--state-dir", sd]);
  check(tl.out.includes('reflection "stuck" stopped at max rounds (2 of 2, max-rounds) without acceptance'),
    `B OK: timeline names the max-rounds stop in plain words`);
  const list = cli(["reflection", "list", "reflection-b1", "--state-dir", sd]);
  check(list.rc === 0 && list.out.includes('reflection "stuck" stopped at max rounds (2 of 2, max-rounds)'),
    `B OK: reflection list names the max-rounds stop`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "reflection-c1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("max-zero ReflectionRefusal") &&
    lines.includes("max-over ReflectionRefusal") &&
    lines.includes("max-fraction ReflectionRefusal") &&
    lines.includes("round-zero ReflectionRefusal") &&
    lines.includes("round-skip ReflectionRefusal") && lines.includes("out of sequence") &&
    lines.includes("round-over-bound ReflectionRefusal") && lines.includes("exceeds the bound") &&
    lines.includes("bad-verdict ReflectionRefusal") &&
    lines.includes("revise-no-critique ReflectionRefusal") && lines.includes("no critique") &&
    lines.includes("oversized-critique ReflectionRefusal") &&
    lines.includes("score-over ReflectionRefusal") &&
    lines.includes("score-fraction ReflectionRefusal") &&
    lines.includes("secret-name ReflectionRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-field ReflectionRefusal") &&
    lines.includes("unknown-field ReflectionRefusal") &&
    lines.includes("repeat ReflectionRefusal") && lines.includes("out of sequence") &&
    lines.includes("max-drift ReflectionRefusal") && lines.includes("drifts") &&
    lines.includes("skip ReflectionRefusal") &&
    lines.includes("clean hostile:round=1/3:revise:score=50:used=1:rem=2:stopped=false") &&
    lines.includes("hostile:round=2/3:accept:score=90:used=2:rem=1:stopped=true:accepted=true"),
    `C OK: hostile specs refused named, clean rounds intact (${lines.slice(0, 900)})`);
  check(reflectionEvents(sd, "reflection-c1").filter((e) => e.event === "reflection-round").length === 2,
    `C OK: only the two clean rounds journaled`);
  const d = runMode(sd, "reflection-c2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage ReflectionRefusal") &&
    dlines.includes("direct-secret ReflectionRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-max ReflectionRefusal") &&
    dlines.includes("clean direct:round=1/1:accept:score=null:used=1:rem=0:stopped=true:accepted=true"),
    `C OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "reflection-d1", "kill").rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => reflectionEvents(sd, "reflection-d1").filter((e) => e.event === "reflection-round").length === 2,
    60_000, "two rounds journaled, slow exec running");
  check(saw, `D OK: two rounds journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "reflection-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "reflection-d1");
  const ev = reflectionEvents(sd, "reflection-d1");
  const rounds = ev.filter((e) => e.event === "reflection-round");
  check(drv2.rc === 0 && queueStatus(sd, "reflection-d1") === "done" &&
    String(r.value).startsWith("kill:slow-done:kill:round=1/3:revise:score=40") &&
    String(r.value).includes("kill:round=2/3:revise:score=65:used=2:rem=1") &&
    String(r.value).includes("kill:round=3/3:accept:score=92:used=3:rem=0:stopped=true:accepted=true:exhausted=false:accepted:next=null") &&
    rounds.length === 3 &&
    rounds.map((e) => e.round).join(",") === "1,2,3" &&
    ev.filter((e) => e.event === "reflection-accepted").length === 1 &&
    ev.filter((e) => e.event === "reflection-exhausted").length === 0,
    `D OK: SIGKILL restart bound exact, each round exactly once (rc=${drv2.rc} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "reflection-e1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "reflection-e1") === "done" &&
    String(r.result?.value).includes("draft:round=3/3:accept:score=95:used=3:rem=0:stopped=true:accepted=true"),
    `E OK: mock leg — host-owned reflection identical (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
