#!/usr/bin/env bun
/**
 * Prompt/version pinning (PM sequence 2026-12-23b slice 4).
 *   A. Registry CLI: set/list/clear, malformed sides/flags
 *      refused named, namespace-scoped, corrupt fails closed.
 *   B. Pin without registry (registryChecked:false, journaled)
 *      and with matching registry (true); timeline words.
 *   C. Drift at resume: pin, gate hold, operator moves
 *      registry, answer, resumed pin refuses named
 *      VersionDriftRefusal journaled version-drift. Matching
 *      registry resumes pinned.
 *   D. Same-run drift: second pin different model refused
 *      named; re-pin original works.
 *   E. Hostile: bad version/hash/direct unknown field
 *      PinRefusal, clean pin after.
 *   F. Cross-shift: pin, SIGKILL in slow exec, restart
 *      re-pin same versions exactly once effect.
 *   G. Mock leg.
 *   VERSION_PINNING_WORKDIR=<dir> bun tests/test-version-pinning.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-version-pinning.ts");
const WORKDIR = process.env.VERSION_PINNING_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "version-pinning-"));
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


const PIN_ARGS = ["--prompt", "triage-prompt@1.2.0", "--model", "claude-sonnet@4.5"];

// ---------------------------------------------------------------- A. registry CLI
{
  const sd = stateDirFor("registry");
  const empty = cli(["pin", "list", "--json", "--state-dir", sd]);
  check(JSON.parse(empty.out).pin === null, `A OK: empty registry lists null pin`);
  const set = cli(["pin", "set", ...PIN_ARGS, "--state-dir", sd]);
  check(set.rc === 0 && JSON.parse(set.out).pin.prompt.version === "1.2.0",
    `A OK: pin set registers prompt+model`);
  const badSide = cli(["pin", "set", "--prompt", "noatsign", "--model", "m@1", "--state-dir", sd]);
  check(badSide.rc === 1 && badSide.err.includes("name@version"), `A OK: malformed --prompt refused named`);
  const badFlag = cli(["pin", "set", ...PIN_ARGS, "--bogus", "1", "--state-dir", sd]);
  check(badFlag.rc === 1 && badFlag.err.includes("unknown flag"), `A OK: unknown flag refused named`);
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  const cross = cli(["pin", "list", "--json", "--namespace", "proj-a", "--state-dir", sd]);
  check(JSON.parse(cross.out).pin === null, `A OK: pin registry namespace-scoped`);
  const clear = cli(["pin", "clear", "--state-dir", sd]);
  const after = cli(["pin", "list", "--json", "--state-dir", sd]);
  check(JSON.parse(clear.out).cleared === true && JSON.parse(after.out).pin === null,
    `A OK: pin clear removes registry`);
  const sd2 = stateDirFor("corrupt");
  fs.mkdirSync(path.join(sd2, "pins"), { recursive: true });
  fs.writeFileSync(path.join(sd2, "pins", "default.json"), "{nope");
  const corrupt = cli(["pin", "list", "--state-dir", sd2]);
  check(corrupt.rc === 1 && corrupt.err.includes("corrupt"), `A OK: corrupt pin registry fails closed`);
}

// ---------------------------------------------------------------- B. pin with/without registry
{
  const sd = stateDirFor("pin");
  const noReg = runMode(sd, "pin-b1", "pin");
  check(noReg.result?.value === "pin:true:triage-prompt@1.2.0+claude-sonnet@4.5:registryfalse",
    `B OK: pin without registry named registryChecked:false (${noReg.result?.value})`);
  cli(["pin", "set", ...PIN_ARGS, "--state-dir", sd]);
  const withReg = runMode(sd, "pin-b2", "pin");
  check(withReg.result?.value === "pin:true:triage-prompt@1.2.0+claude-sonnet@4.5:registrytrue",
    `B OK: matching registry pin registryChecked:true`);
  const ev = journalEvents(sd, "pin-b2").filter((e) => e.event === "version-pinned");
  check(ev.length === 1 && ev[0].registryChecked === true, `B OK: version-pinned journaled`);
  const tl = cli(["timeline", "pin-b2", "--state-dir", sd]);
  check(tl.out.includes("pinned prompt"), `B OK: timeline names the pin`);
}

// ---------------------------------------------------------------- C. drift at resume
{
  const sd = stateDirFor("drift");
  cli(["pin", "set", ...PIN_ARGS, "--state-dir", sd]);
  submit(sd, "pin-c1", "gate-pin"); drive(sd);
  check(queueStatus(sd, "pin-c1") === "held", `C OK: run held at gate after pin`);
  cli(["pin", "set", "--prompt", "triage-prompt@2.0.0", "--model", "claude-sonnet@4.5", "--state-dir", sd]);
  cli(["deliver-gate", "pin-c1", '{"answer":"yes"}', "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "pin-c1");
  const lines = (r.lines ?? []).join("\n");
  check(queueStatus(sd, "pin-c1") === "done" &&
    lines.includes("resume-pin VersionDriftRefusal") && lines.includes("drift"),
    `C OK: registry moved while held — resumed pin drift-refused named (${lines.slice(0, 300)})`);
  check(journalEvents(sd, "pin-c1").some((e) => e.event === "version-drift"),
    `C OK: version-drift journaled`);
  // Matching registry resumes pinned.
  cli(["pin", "set", ...PIN_ARGS, "--state-dir", sd]);
  submit(sd, "pin-c2", "gate-pin"); drive(sd);
  cli(["deliver-gate", "pin-c2", '{"answer":"yes"}', "--state-dir", sd]);
  drive(sd);
  const r2 = result(sd, "pin-c2");
  check(String((r2.lines ?? [])[0]).includes("resume-pin UNEXPECTED-OK") &&
    queueStatus(sd, "pin-c2") === "done",
    `C OK: matching registry resumes pinned (lines=${JSON.stringify(r2.lines)})`);
}

// ---------------------------------------------------------------- D. same-run drift
{
  const sd = stateDirFor("same-run");
  const r = runMode(sd, "pin-d1", "same-run-drift");
  const lines = (r.result?.lines ?? []).join("\n");
  check(lines.includes("drift VersionDriftRefusal") && lines.includes("this run pins") &&
    lines.includes("repinned true"),
    `D OK: same-run drift refused named, original re-pins (${lines.slice(0, 300)})`);
}

// ---------------------------------------------------------------- E. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "pin-e1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-version PinRefusal") &&
    lines.includes("bad-hash PinRefusal") &&
    lines.includes("direct-unknown-field PinRefusal") &&
    lines.includes("clean true"),
    `E OK: hostile pins refused named, clean after (${lines.slice(0, 300)})`);
}

// ---------------------------------------------------------------- F. kill cross-shift
{
  const sd = stateDirFor("kill");
  cli(["pin", "set", ...PIN_ARGS, "--state-dir", sd]);
  check(submit(sd, "pin-f1", "kill").rc === 0, `F OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => journalEvents(sd, "pin-f1").some((e) => e.event === "version-pinned"),
    60_000, "pin journaled, slow exec running");
  await sleep(1000);
  check(saw, `F OK: pinned before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "pin-f1") !== "done") drv2 = drive(sd);
  const r = result(sd, "pin-f1");
  check(drv2.rc === 0 && queueStatus(sd, "pin-f1") === "done" &&
    r.value === "kill:true:true:registrytrue:slow-done" && counter(sd).length === 1,
    `F OK: restart re-pins same versions, exactly once (value=${r.value} counter=${counter(sd).length})`);
}

// ---------------------------------------------------------------- G. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "pin-g1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "pin-g1") === "done" && String(r.result?.value).startsWith("pin:true"),
    `G OK: mock leg pin (${r.err.slice(0, 150)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
