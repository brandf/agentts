#!/usr/bin/env bun
/**
 * Assertion trap (PM sequence 2026-12-23f slice 6).
 *   A. Pass continues; failure parks held, list
 *      pending, wrong verb + override-on-unparked
 *      refused, override resumes with by/reason;
 *      journal + timeline + assertion list.
 *   B. Hostile: non-boolean condition, oversized
 *      message/detail, secret name+field, unknown
 *      field refused named AssertionRefusal, only
 *      clean passes journaled, no park; direct-trap
 *      garbage same. Fail settles AssertionFailure
 *      named exactly once.
 *   C. Cross-shift: pass then failure parks; driver
 *      SIGKILLed while parked; override queued while
 *      dead; restart resumes exactly once.
 *   D. Mock leg: host-owned assertion identical.
 *   ASSERTION_WORKDIR=<dir> bun tests/test-assertion.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-assertion.ts");
const WORKDIR = process.env.ASSERTION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "assertion-"));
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
function assertionEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["assertion-passed","assertion-parked","assertion-overridden","assertion-failed"].includes(e.event));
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


// ---------------------------------------------------------------- A. pass + park/override
{
  const sd = stateDirFor("basic");
  const r = runMode(sd, "assertion-a1", "pass");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "assertion-a1") === "done" &&
    lines.includes("balance:status=passed:passed=true:condition=true:overridden=false") &&
    assertionEvents(sd, "assertion-a1").length === 2,
    `A OK: true condition passes and continues, journaled (${lines.slice(0, 300)} ${r.err.slice(0, 200)})`);
  const notParked = cli(["assertion", "override", "assertion-a1", "--state-dir", sd]);
  check(notParked.rc === 1 &&
    `${notParked.out} ${notParked.err}`.includes("not parked at an assertion trap"),
    `A OK: override on an unparked run refused named (rc=${notParked.rc})`);
  check(submit(sd, "assertion-a2", "park").rc === 0, `A OK: park run submitted`);
  drive(sd);
  check(queueStatus(sd, "assertion-a2") === "held" &&
    assertionEvents(sd, "assertion-a2").some((e) => e.event === "assertion-parked"),
    `A OK: false condition parks the run held, assertion-parked journaled`);
  const list = cli(["assertion", "list", "assertion-a2", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.assertion.length === 2 &&
    parsed.assertion[1].status === "pending" &&
    parsed.assertion[1].name === "quota" &&
    parsed.assertion[1].message === "quota exceeded",
    `A OK: assertion list --json shows the pending failure named`);
  const bogus = cli(["assertion", "bogus", "assertion-a2", "--state-dir", sd]);
  check(bogus.rc === 1 && queueStatus(sd, "assertion-a2") === "held",
    `A OK: wrong assertion verb refused, run stays held (rc=${bogus.rc})`);
  const ov = cli(["assertion", "override", "assertion-a2",
    "--by", "ops", "--reason", "known spike", "--state-dir", sd]);
  check(ov.rc === 0, `A OK: override queued (${ov.out.trim().slice(0, 160)} ${ov.err.slice(0, 120)})`);
  drive(sd);
  if (queueStatus(sd, "assertion-a2") !== "done") drive(sd);
  const res = result(sd, "assertion-a2");
  check(queueStatus(sd, "assertion-a2") === "done" &&
    String(res.value).includes(
      "park:quota:status=overridden:passed=false:condition=false:overridden=true:by=ops:reason=known spike:message=quota exceeded"),
    `A OK: override resumes with by/reason journaled (${res.value})`);
  const tl = cli(["timeline", "assertion-a2", "--state-dir", sd]);
  check(tl.out.includes('assertion "quota" parked: quota exceeded') &&
    tl.out.includes('assertion "quota" overridden: quota exceeded (by ops: known spike)'),
    `A OK: timeline names park + override in plain words`);
  const plain = cli(["assertion", "list", "assertion-a2", "--name", "quota", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('assertion "quota" assertion-overridden: quota exceeded (by ops: known spike)'),
    `A OK: assertion list --name names the override in plain words`);
}

// ---------------------------------------------------------------- B. hostile + fail settle
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "assertion-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("non-boolean AssertionRefusal") && lines.includes("must be a boolean") &&
    lines.includes("oversized-message AssertionRefusal") &&
    lines.includes("oversized-detail AssertionRefusal") &&
    lines.includes("secret-name AssertionRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-field AssertionRefusal") &&
    lines.includes("unknown-field AssertionRefusal") &&
    lines.includes("clean balance:status=passed"),
    `B OK: hostile specs refused named, clean pass intact, no park (${lines.slice(0, 1400)})`);
  check(assertionEvents(sd, "assertion-b1").length === 2 &&
    assertionEvents(sd, "assertion-b1").every((e) => e.event === "assertion-passed"),
    `B OK: only the clean passes journaled (${assertionEvents(sd, "assertion-b1").length})`);
  const d = runMode(sd, "assertion-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage AssertionRefusal") &&
    dlines.includes("direct-secret AssertionRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-non-boolean AssertionRefusal") &&
    dlines.includes("clean balance:status=passed") &&
    assertionEvents(sd, "assertion-b2").length === 2,
    `B OK: direct trap() garbage + non-boolean get the same named refusals`);
  check(submit(sd, "assertion-b3", "park").rc === 0, `B OK: fail-settle run submitted`);
  drive(sd);
  const fail = cli(["assertion", "fail", "assertion-b3",
    "--by", "ops", "--reason", "real breach", "--state-dir", sd]);
  check(fail.rc === 0,
    `B OK: fail queued against the parked assertion`);
  drive(sd);
  if (queueStatus(sd, "assertion-b3") !== "done") drive(sd);
  const res = result(sd, "assertion-b3");
  const ev = assertionEvents(sd, "assertion-b3");
  check(queueStatus(sd, "assertion-b3") === "done" &&
    String(res.value).includes(
      'park:settled AssertionFailure: assertion "quota" failed and was settled fail by ops: real breach — quota exceeded') &&
    ev.filter((e) => e.event === "assertion-failed").length === 1 &&
    ev.filter((e) => e.event === "assertion-parked").length === 1,
    `B OK: fail settles AssertionFailure named exactly once (${res.value})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "assertion-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => assertionEvents(sd, "assertion-c1")
        .some((e) => e.event === "assertion-parked") &&
      queueStatus(sd, "assertion-c1") === "held",
    60_000, "assertion parked, run held");
  check(saw, `C OK: assertion parked before kill, run held`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ov = cli(["assertion", "override", "assertion-c1",
    "--by", "ops", "--reason", "while dead", "--state-dir", sd]);
  check(ov.rc === 0, `C OK: override queued while driver dead (${ov.out.trim().slice(0, 160)} ${ov.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "assertion-c1") !== "done") drv2 = drive(sd);
  const res = result(sd, "assertion-c1");
  const ev = assertionEvents(sd, "assertion-c1");
  check(drv2.rc === 0 && queueStatus(sd, "assertion-c1") === "done" &&
    String(res.value).includes(
      "kill:quota:status=overridden:passed=false:condition=false:overridden=true:by=ops:reason=while dead") &&
    ev.filter((e) => e.event === "assertion-passed").length === 1 &&
    ev.filter((e) => e.event === "assertion-parked").length === 1 &&
    ev.filter((e) => e.event === "assertion-overridden").length === 1,
    `C OK: SIGKILL while parked cross-shift override resumes exactly once (rc=${drv2.rc} value=${res.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  check(submit(sd, "assertion-d1", "mock", { adapter: "mock" }).rc === 0,
    `D OK: mock run submitted`);
  drive(sd, { adapter: "mock" });
  check(queueStatus(sd, "assertion-d1") === "held",
    `D OK: mock leg parks at the failed assertion identically`);
  const ov = cli(["assertion", "override", "assertion-d1",
    "--by", "ops", "--reason", "mock ok", "--state-dir", sd]);
  drive(sd, { adapter: "mock" });
  if (queueStatus(sd, "assertion-d1") !== "done") drive(sd, { adapter: "mock" });
  const res = result(sd, "assertion-d1");
  check(ov.rc === 0 && queueStatus(sd, "assertion-d1") === "done" &&
    String(res.value).includes(
      "mock:quota:status=overridden:passed=false:condition=false:overridden=true:by=ops:reason=mock ok"),
    `D OK: mock leg — host-owned assertion identical (${res.value})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
