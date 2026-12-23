#!/usr/bin/env bun
/**
 * Approval-escalation trap (PM sequence 2026-12-23c slice 4).
 *   A. Approve: parks held (approval-parked chain + approver
 *      + hash + wake), inbox lists approve/reject, wrong
 *      answer refused still held, approve resumes
 *      approved:true approver alice level 0, timeline plain
 *      words.
 *   B. Reject: reject resumes approved:false rejected:true,
 *      approval-rejected journaled.
 *   C. Escalate: 2s interval unanswered, queue-run wake
 *      sweep escalates alice -> bob across process exits
 *      (approval-escalated, question re-aimed), approve then
 *      credits bob level 1 escalations 1.
 *   D. Expire: 900ms expiry, sweep re-drive throws
 *      ApprovalExpired named (chain + last approver),
 *      approval-expired journaled once, timeline names it.
 *   E. Expire-reject + late answer: onExpire reject returns
 *      expired:true, late queued approve discarded named.
 *   F. Hostile: empty/duplicate/secret/bad chain, empty
 *      question, bad intervals, expiry not outliving first
 *      escalation, bad onExpire, secret/unknown field, chain
 *      cap + direct-trap garbage refused named
 *      ApprovalRefusal, nothing asked (no approval events).
 *   G. Cross-shift: driver SIGKILLed in slow exec after the
 *      approval journaled; restart completes, approval events
 *      journaled exactly once.
 *   H. Mock leg: host-owned, parks identically under mock.
 *   APPROVAL_ESCALATION_WORKDIR=<dir> bun tests/test-approval-escalation.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-approval-escalation.ts");
const WORKDIR = process.env.APPROVAL_ESCALATION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "approval-escalation-"));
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
function approvalEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("approval-"));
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

// ---------------------------------------------------------------- A. approve
{
  const sd = stateDirFor("approve");
  submit(sd, "appr-a1", "approve"); drive(sd);
  check(queueStatus(sd, "appr-a1") === "held", `A OK: approval parks held`);
  const parked = approvalEvents(sd, "appr-a1").filter((e) => e.event === "approval-parked");
  check(parked.length === 1 && parked[0].approver === "alice" && parked[0].level === 0 &&
    parked[0].chain.join(",") === "alice,bob" &&
    typeof parked[0].questionHash === "string" && parked[0].questionHash.length === 64 &&
    parked[0].wakeAtMs === parked[0].requestedAtMs + 60_000 &&
    parked[0].expiresAtMs === parked[0].requestedAtMs + 120_000 &&
    parked[0].options.join(",") === "approve,reject" &&
    String(parked[0].question).includes("alice") &&
    String(parked[0].question).includes("Ship the thing (appr-a1)?"),
    `A OK: approval-parked journaled chain + approver + hash + wake/expiry + options`);
  const inbox = cli(["inbox", "--json", "--state-dir", sd]);
  check(inbox.out.includes("appr-a1") && inbox.out.includes("approve"),
    `A OK: inbox lists parked approval with approve option`);
  const wrong = cli(["deliver-gate", "appr-a1", '{"answer":"maybe"}', "--state-dir", sd]);
  check(wrong.rc === 1 && queueStatus(sd, "appr-a1") === "held",
    `A OK: wrong answer refused named, still held`);
  const resume = cli(["inbox", "resume", "appr-a1", '{"answer":"approve"}', "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "appr-a1");
  check(resume.rc === 0 && queueStatus(sd, "appr-a1") === "done" &&
    r.value === "approve:approved=true:approver=alice:level=0:escalations=0:expired=false:rejected=false:chain=alice,bob" &&
    approvalEvents(sd, "appr-a1").filter((e) => e.event === "approval-approved").length === 1,
    `A OK: approve resumes approved:true alice level 0, journaled once (value=${r.value})`);
  const tl = cli(["timeline", "appr-a1", "--state-dir", sd]);
  check(tl.out.includes("approval requested from alice (chain alice -> bob)") &&
    tl.out.includes("approval APPROVED by alice (level 0, 0 escalation(s))"),
    `A OK: timeline names request + approval in plain words`);
}

// ---------------------------------------------------------------- B. reject
{
  const sd = stateDirFor("reject");
  submit(sd, "appr-b1", "reject"); drive(sd);
  cli(["inbox", "resume", "appr-b1", '{"answer":"reject"}', "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "appr-b1");
  check(queueStatus(sd, "appr-b1") === "done" &&
    String(r.value).includes("approved=false:approver=alice") &&
    String(r.value).includes("rejected=true") &&
    approvalEvents(sd, "appr-b1").some((e) => e.event === "approval-rejected"),
    `B OK: reject resumes approved:false rejected:true, journaled (value=${r.value})`);
}

// ---------------------------------------------------------------- C. escalate
{
  const sd = stateDirFor("escalate");
  submit(sd, "appr-c1", "escalate"); drive(sd);
  check(queueStatus(sd, "appr-c1") === "held" &&
    approvalEvents(sd, "appr-c1").filter((e) => e.event === "approval-escalated").length === 0,
    `C OK: parked at alice, no escalation yet`);
  await sleep(2_300);
  drive(sd);
  const esc = approvalEvents(sd, "appr-c1").filter((e) => e.event === "approval-escalated");
  check(queueStatus(sd, "appr-c1") === "held" && esc.length === 1 &&
    esc[0].fromApprover === "alice" && esc[0].toApprover === "bob" && esc[0].level === 1 &&
    String(esc[0].question).includes("Approval needed from bob"),
    `C OK: wake sweep escalated alice -> bob across process exits, still held`);
  const inbox = cli(["inbox", "--json", "--state-dir", sd]);
  check(inbox.out.includes("bob"), `C OK: inbox question re-aimed at bob`);
  const tl = cli(["timeline", "appr-c1", "--state-dir", sd]);
  check(tl.out.includes("approval ESCALATED from alice to bob (level 1)"),
    `C OK: timeline names the escalation in plain words`);
  cli(["inbox", "resume", "appr-c1", '{"answer":"approve"}', "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "appr-c1");
  check(queueStatus(sd, "appr-c1") === "done" &&
    String(r.value).includes("approved=true:approver=bob:level=1:escalations=1"),
    `C OK: approve after escalation credits bob level 1 (value=${r.value})`);
}

// ---------------------------------------------------------------- D. expire throw
{
  const sd = stateDirFor("expire");
  submit(sd, "appr-d1", "expire"); drive(sd);
  check(queueStatus(sd, "appr-d1") === "held", `D OK: short-expiry approval parks held`);
  await sleep(1_200);
  drive(sd);
  const r = result(sd, "appr-d1");
  const lines = (r?.lines ?? []).join("\n");
  const expired = approvalEvents(sd, "appr-d1").filter((e) => e.event === "approval-expired");
  check(queueStatus(sd, "appr-d1") === "done" && r.value === "expire-done" &&
    lines.includes("expire-throw ApprovalExpired") && lines.includes("EXPIRED after 900ms") &&
    lines.includes("chain alice -> bob") &&
    expired.length === 1 && expired[0].expiresAfterMs === 900,
    `D OK: expiry throws ApprovalExpired named, journaled once (${lines.slice(0, 300)})`);
  const tl = cli(["timeline", "appr-d1", "--state-dir", sd]);
  check(tl.out.includes("approval EXPIRED with no decision"),
    `D OK: timeline names the expiry in plain words`);
}

// ---------------------------------------------------------------- E. expire-reject late
{
  const sd = stateDirFor("expire-reject");
  submit(sd, "appr-e1", "expire-reject"); drive(sd);
  await sleep(1_100);
  const late = cli(["inbox", "resume", "appr-e1", '{"answer":"approve"}', "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "appr-e1");
  const expired = approvalEvents(sd, "appr-e1").filter((e) => e.event === "approval-expired");
  check(late.rc === 0 && queueStatus(sd, "appr-e1") === "done" &&
    String(r.value).includes("approved=false") && String(r.value).includes("expired=true") &&
    expired.length === 1 && expired[0].lateAnswerDiscarded === "approve" &&
    approvalEvents(sd, "appr-e1").filter((e) => e.event === "approval-approved").length === 0,
    `E OK: onExpire reject returns expired:true, late approve discarded named (value=${r.value})`);
}

// ---------------------------------------------------------------- F. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "appr-f1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("empty-chain ApprovalRefusal") &&
    lines.includes("duplicate-approver ApprovalRefusal") && lines.includes("unique") &&
    lines.includes("secret-approver ApprovalRefusal") && lines.includes("secret-named") &&
    lines.includes("bad-approver ApprovalRefusal") &&
    lines.includes("empty-question ApprovalRefusal") &&
    lines.includes("zero-escalate ApprovalRefusal") &&
    lines.includes("negative-expire ApprovalRefusal") &&
    lines.includes("expire-before-escalate ApprovalRefusal") && lines.includes("outlive") &&
    lines.includes("bad-onexpire ApprovalRefusal") &&
    lines.includes("secret-field ApprovalRefusal") &&
    lines.includes("unknown-field ApprovalRefusal") &&
    lines.includes("too-many-chain ApprovalRefusal"),
    `F OK: hostile specs refused named (${lines.slice(0, 600)})`);
  check(approvalEvents(sd, "appr-f1").length === 0,
    `F OK: refusals asked nothing (no approval events journaled)`);
  const d = runMode(sd, "appr-f2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage ApprovalRefusal") &&
    dlines.includes("direct-secret ApprovalRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-empty-chain ApprovalRefusal") &&
    dlines.includes("direct-bad-interval ApprovalRefusal"),
    `F OK: direct trap() garbage gets the same named refusals`);
  check(approvalEvents(sd, "appr-f2").length === 0,
    `F OK: direct refusals journaled no approval event`);
}

// ---------------------------------------------------------------- G. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "appr-g1", "kill").rc === 0, `G OK: kill run submitted`);
  drive(sd);
  cli(["inbox", "resume", "appr-g1", '{"answer":"approve"}', "--state-dir", sd]);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => approvalEvents(sd, "appr-g1").some((e) => e.event === "approval-approved"),
    60_000, "approval journaled, slow exec running");
  check(saw, `G OK: approval done + journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "appr-g1") !== "done") drv2 = drive(sd);
  const r = result(sd, "appr-g1");
  const ev = approvalEvents(sd, "appr-g1");
  check(drv2.rc === 0 && queueStatus(sd, "appr-g1") === "done" &&
    String(r.value).startsWith("kill:approved=true:approver=alice") &&
    String(r.value).endsWith(":slow-done") &&
    ev.filter((e) => e.event === "approval-parked").length === 1 &&
    ev.filter((e) => e.event === "approval-approved").length === 1,
    `G OK: restart completes exactly once, approval events journaled once (rc=${drv2.rc} status=${queueStatus(sd, "appr-g1")} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- H. mock
{
  const sd = stateDirFor("mock");
  submit(sd, "appr-h1", "mock", { adapter: "mock" });
  drive(sd, { adapter: "mock" });
  const parked = approvalEvents(sd, "appr-h1").filter((e) => e.event === "approval-parked");
  check(queueStatus(sd, "appr-h1") === "held" && parked.length === 1 &&
    parked[0].approver === "alice",
    `H OK: mock leg — host-owned approval parks identically`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
