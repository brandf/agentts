#!/usr/bin/env bun
/**
 * Feedback trap (PM sequence 2026-12-23c slice 6).
 *   A. Round-trip: parks held (feedback-parked hash + scale,
 *      raw output absent), feedback list shows pending,
 *      wrong rating refused named still held, feedback give
 *      rating/comment/by resumes with the answer journaled
 *      feedback-recorded against the output hash, feedback
 *      list --json queries it back, timeline plain words.
 *   B. Custom scale 0-10: rating 10 accepted, rating 11
 *      refused first.
 *   C. Garbage queued answer via deliver-gate refuses named
 *      FeedbackRefusal at the trap, nothing recorded; give
 *      on non-parked + list unknown refused named.
 *   D. Hostile: empty output / bad scale x3 / secret field /
 *      unknown field / oversize prompt + direct-trap garbage
 *      refused named FeedbackRefusal, no feedback events.
 *   E. Cross-shift: driver SIGKILLed in slow exec after
 *      feedback recorded; restart completes, feedback events
 *      journaled exactly once.
 *   F. Mock leg: host-owned, parks identically under mock.
 *   FEEDBACK_WORKDIR=<dir> bun tests/test-feedback.ts
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-feedback.ts");
const WORKDIR = process.env.FEEDBACK_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "feedback-"));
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
function feedbackEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("feedback-"));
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

// ---------------------------------------------------------------- A. round-trip
{
  const sd = stateDirFor("roundtrip");
  submit(sd, "fb-a1", "roundtrip"); drive(sd);
  check(queueStatus(sd, "fb-a1") === "held", `A OK: feedback parks held`);
  const parked = feedbackEvents(sd, "fb-a1").filter((e) => e.event === "feedback-parked");
  const wantHash = crypto.createHash("sha256")
    .update("RAW-OUTPUT-TEXT the answer for fb-a1.").digest("hex");
  check(parked.length === 1 && parked[0].outputHash === wantHash &&
    parked[0].minRating === 1 && parked[0].maxRating === 5 &&
    String(parked[0].question).includes("How good is this answer?") &&
    !JSON.stringify(parked).includes("RAW-OUTPUT-TEXT"),
    `A OK: feedback-parked journaled output hash + scale, raw output absent`);
  const pending = cli(["feedback", "list", "fb-a1", "--json", "--state-dir", sd]);
  check(pending.rc === 0 && pending.out.includes('"status": "pending"') &&
    pending.out.includes(wantHash),
    `A OK: feedback list queries the pending request`);
  const wrong = cli(["feedback", "give", "fb-a1", "--rating", "9", "--state-dir", sd]);
  check(wrong.rc === 1 && `${wrong.out}${wrong.err}`.includes("outside the declared scale [1, 5]") &&
    queueStatus(sd, "fb-a1") === "held",
    `A OK: wrong rating refused named, still held`);
  const give = cli(["feedback", "give", "fb-a1", "--rating", "4",
    "--comment", "Solid answer", "--by", "alice", "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "fb-a1");
  check(give.rc === 0 && queueStatus(sd, "fb-a1") === "done" &&
    r.value === `roundtrip:rating=4:comment=Solid answer:by=alice:scale=1-5:hash=${wantHash.slice(0, 12)}` &&
    feedbackEvents(sd, "fb-a1").filter((e) => e.event === "feedback-recorded").length === 1,
    `A OK: give resumes rating/comment/by, journaled once (value=${r.value})`);
  const listed = cli(["feedback", "list", "fb-a1", "--json", "--state-dir", sd]);
  let parsed: any = null;
  try { parsed = JSON.parse(listed.out); } catch { /* checked below */ }
  check(listed.rc === 0 && parsed?.feedback?.length === 1 &&
    parsed.feedback[0].status === "recorded" && parsed.feedback[0].rating === 4 &&
    parsed.feedback[0].comment === "Solid answer" && parsed.feedback[0].by === "alice" &&
    parsed.feedback[0].outputHash === wantHash,
    `A OK: feedback list --json queries recorded feedback against output hash`);
  const tl = cli(["timeline", "fb-a1", "--state-dir", sd]);
  check(tl.out.includes("feedback requested on output") &&
    tl.out.includes('feedback recorded — rating 4/5 by alice: "Solid answer"'),
    `A OK: timeline names request + recorded feedback in plain words`);
}

// ---------------------------------------------------------------- B. custom scale
{
  const sd = stateDirFor("scale");
  submit(sd, "fb-b1", "scale"); drive(sd);
  const wrong = cli(["feedback", "give", "fb-b1", "--rating", "11", "--state-dir", sd]);
  const give = cli(["feedback", "give", "fb-b1", "--rating", "10", "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "fb-b1");
  check(wrong.rc === 1 && give.rc === 0 && queueStatus(sd, "fb-b1") === "done" &&
    String(r.value).includes("rating=10") && String(r.value).includes("scale=0-10") &&
    String(r.value).includes("by=operator"),
    `B OK: custom 0-10 scale enforced, default by=operator (value=${r.value})`);
}

// ---------------------------------------------------------------- C. garbage + refusals
{
  const sd = stateDirFor("garbage");
  submit(sd, "fb-c1", "garbage"); drive(sd);
  cli(["deliver-gate", "fb-c1", '{"answer":"feedback"}', "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "fb-c1");
  const lines = (r?.lines ?? []).join("\n");
  check(r.value === "garbage-done" &&
    lines.includes("garbage-answer FeedbackRefusal") &&
    lines.includes("outside the declared scale"),
    `C OK: queued garbage answer refuses named at the trap (${lines.slice(0, 300)})`);
  check(feedbackEvents(sd, "fb-c1").filter((e) => e.event === "feedback-recorded").length === 0,
    `C OK: garbage recorded nothing`);
  const giveDone = cli(["feedback", "give", "fb-c1", "--rating", "3", "--state-dir", sd]);
  check(giveDone.rc === 1 && `${giveDone.out}${giveDone.err}`.includes("not parked at a feedback trap"),
    `C OK: give on non-parked run refused named`);
  const listUnknown = cli(["feedback", "list", "fb-nope", "--state-dir", sd]);
  check(listUnknown.rc === 1 && `${listUnknown.out}${listUnknown.err}`.includes("no run fb-nope"),
    `C OK: list on unknown run refused named`);
}

// ---------------------------------------------------------------- D. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "fb-d1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("empty-output FeedbackRefusal") &&
    lines.includes("bad-scale-equal FeedbackRefusal") &&
    lines.includes("bad-scale-negative FeedbackRefusal") &&
    lines.includes("bad-scale-float FeedbackRefusal") &&
    lines.includes("secret-field FeedbackRefusal") && lines.includes("secret-named") &&
    lines.includes("unknown-field FeedbackRefusal") &&
    lines.includes("oversize-prompt FeedbackRefusal"),
    `D OK: hostile specs refused named (${lines.slice(0, 500)})`);
  check(feedbackEvents(sd, "fb-d1").length === 0,
    `D OK: refusals recorded nothing (no feedback events)`);
  const d = runMode(sd, "fb-d2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage FeedbackRefusal") &&
    dlines.includes("direct-secret FeedbackRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-scale FeedbackRefusal"),
    `D OK: direct trap() garbage gets the same named refusals`);
  check(feedbackEvents(sd, "fb-d2").length === 0,
    `D OK: direct refusals journaled no feedback event`);
}

// ---------------------------------------------------------------- E. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "fb-e1", "kill").rc === 0, `E OK: kill run submitted`);
  drive(sd);
  cli(["feedback", "give", "fb-e1", "--rating", "5", "--comment", "Great", "--state-dir", sd]);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => feedbackEvents(sd, "fb-e1").some((e) => e.event === "feedback-recorded"),
    60_000, "feedback recorded, slow exec running");
  check(saw, `E OK: feedback recorded + journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "fb-e1") !== "done") drv2 = drive(sd);
  const r = result(sd, "fb-e1");
  const ev = feedbackEvents(sd, "fb-e1");
  check(drv2.rc === 0 && queueStatus(sd, "fb-e1") === "done" &&
    String(r.value).startsWith("kill:rating=5:comment=Great") &&
    String(r.value).endsWith(":slow-done") &&
    ev.filter((e) => e.event === "feedback-parked").length === 1 &&
    ev.filter((e) => e.event === "feedback-recorded").length === 1,
    `E OK: restart completes exactly once, feedback events journaled once (rc=${drv2.rc} status=${queueStatus(sd, "fb-e1")} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- F. mock
{
  const sd = stateDirFor("mock");
  submit(sd, "fb-f1", "mock", { adapter: "mock" });
  drive(sd, { adapter: "mock" });
  const parked = feedbackEvents(sd, "fb-f1").filter((e) => e.event === "feedback-parked");
  const listed = cli(["feedback", "list", "fb-f1", "--state-dir", sd]);
  check(queueStatus(sd, "fb-f1") === "held" && parked.length === 1 &&
    listed.out.includes("pending"),
    `F OK: mock leg — host-owned feedback parks identically, listable`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
