#!/usr/bin/env bun
/**
 * Grounded-answer trap (PM sequence 2026-12-23c slice 3).
 *   A. Pass + partial: every claim cited returns ratio 1 +
 *      source ids, grounded-answer-checked journaled counts
 *      + ratio + hashes (raw claim/source text absent),
 *      timeline plain words; minCitedRatio 0.5 passes at
 *      ratio 0.5 naming the uncited claim index.
 *   B. Park override/fail: uncited claim + unknown source
 *      id parks held named (grounded-answer-parked with
 *      uncited indexes + unknown ids, raw claim text absent
 *      from the event/question), inbox lists override/fail,
 *      wrong answer refused still held, override resumes
 *      overridden:true, fail settles failed with
 *      grounded-answer-failed; timeline names the park.
 *   C. Throw: onFail throw raises GroundedAnswerParked
 *      naming uncited indexes + unknown ids (unknown-id
 *      fails even at minCitedRatio 0), raw claim text absent
 *      from the throw; clean call after passes.
 *   D. Hostile: empty claims/sources / duplicate source id
 *      / ratio out of range / secret-named field (top +
 *      source + claim) / unknown field / bad onFail / empty
 *      answer / bad + secret source id / claim without
 *      sourceIds / too many claims + direct-trap garbage
 *      refused named GroundedAnswerRefusal, nothing passes
 *      (only the clean call journals grounded-answer-checked).
 *   E. Cross-shift: driver SIGKILLed in slow exec after the
 *      grounded-answer result journaled; restart completes,
 *      grounded-answer events journaled exactly once.
 *   F. Mock leg: host-owned, same pass under mock.
 *   GROUNDED_ANSWER_WORKDIR=<dir> bun tests/test-grounded-answer.ts
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-grounded-answer.ts");
const WORKDIR = process.env.GROUNDED_ANSWER_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "grounded-answer-"));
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
function groundedEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("grounded-answer-"));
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

// ---------------------------------------------------------------- A. pass/partial
{
  const sd = stateDirFor("basic");
  const p = runMode(sd, "ground-a1", "pass");
  check(queueStatus(sd, "ground-a1") === "done" &&
    p.result?.value === "pass:Sky blue, water wet (ground-a1).:ratio=1:sources=doc-alpha,doc-beta:overridden=false:uncited=0",
    `A OK: fully cited answer passes ratio 1 with source ids (${p.err.slice(0, 200)})`);
  const pev = groundedEvents(sd, "ground-a1");
  const wantHash = crypto.createHash("sha256")
    .update("Sky blue, water wet (ground-a1).").digest("hex");
  check(pev.length === 1 && pev[0].event === "grounded-answer-checked" &&
    pev[0].claimCount === 2 && pev[0].citedCount === 2 && pev[0].citedRatio === 1 &&
    pev[0].minCitedRatio === 1 && pev[0].sourceCount === 2 &&
    pev[0].sources.join(",") === "doc-alpha,doc-beta" &&
    pev[0].answerHash === wantHash && typeof pev[0].claimsHash === "string",
    `A OK: grounded-answer-checked journaled counts + ratio + hashes + source ids`);
  check(!JSON.stringify(pev).includes("The sky is blue") &&
    !JSON.stringify(pev).includes("Alpha says"),
    `A OK: grounded-answer events carry no raw claim/source text`);
  const tl = cli(["timeline", "ground-a1", "--state-dir", sd]);
  check(tl.out.includes("grounded answer checked — 2/2 claim(s) cited from 2 source(s)"),
    `A OK: timeline names the check in plain words`);
  const r = runMode(sd, "ground-a2", "partial");
  check(r.result?.value === "partial:ratio=0.5:uncited=1:overridden=false",
    `A OK: minCitedRatio 0.5 passes at ratio 0.5 naming uncited index (${r.result?.value})`);
  const rev = groundedEvents(sd, "ground-a2");
  check(rev.length === 1 && rev[0].citedRatio === 0.5 &&
    rev[0].uncitedClaimIndexes.join(",") === "1" &&
    !JSON.stringify(rev).includes("RAW-UNCITED-CLAIM-TEXT"),
    `A OK: partial pass journals ratio + uncited index, no raw claim text`);
}

// ---------------------------------------------------------------- B. park override/fail
{
  const sd = stateDirFor("park");
  submit(sd, "ground-b1", "park"); drive(sd);
  check(queueStatus(sd, "ground-b1") === "held", `B OK: uncited answer parks held`);
  const parked = groundedEvents(sd, "ground-b1")
    .filter((e) => e.event === "grounded-answer-parked");
  check(parked.length === 1 &&
    parked[0].uncitedClaimIndexes.join(",") === "1,2" &&
    parked[0].unknownSourceIds.join(",") === "doc-ghost" &&
    parked[0].citedCount === 1 && parked[0].claimCount === 3 &&
    parked[0].options.join(",") === "override,fail" &&
    String(parked[0].question).includes("uncited claim indexes [1, 2]") &&
    String(parked[0].question).includes("doc-ghost"),
    `B OK: grounded-answer-parked journaled uncited indexes + unknown ids + options`);
  check(!JSON.stringify(parked).includes("RAW-UNCITED-CLAIM-TEXT"),
    `B OK: parked event + question carry no raw claim text`);
  const inbox = cli(["inbox", "--json", "--state-dir", sd]);
  check(inbox.out.includes("ground-b1") && inbox.out.includes("override"),
    `B OK: inbox lists parked grounded answer with override option`);
  const tl = cli(["timeline", "ground-b1", "--state-dir", sd]);
  check(tl.out.includes("grounded answer PARKED uncited — 1/3 claim(s) cited") &&
    !tl.out.includes("RAW-UNCITED-CLAIM-TEXT"),
    `B OK: timeline names the park in plain words, no raw claim text`);
  const wrong = cli(["deliver-gate", "ground-b1", '{"answer":"accept"}', "--state-dir", sd]);
  check(wrong.rc === 1 && queueStatus(sd, "ground-b1") === "held",
    `B OK: wrong park answer refused named, still held`);
  const resume = cli(["inbox", "resume", "ground-b1", '{"answer":"override"}', "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "ground-b1");
  check(resume.rc === 0 && queueStatus(sd, "ground-b1") === "done" &&
    String(r.value).startsWith("park:ratio=0.333") &&
    String(r.value).includes("uncited=1,2:unknown=doc-ghost:overridden=true") &&
    groundedEvents(sd, "ground-b1")
      .filter((e) => e.event === "grounded-answer-overridden").length === 1,
    `B OK: override resumes overridden:true, journaled once (value=${r.value})`);
  submit(sd, "ground-b2", "park"); drive(sd);
  cli(["inbox", "resume", "ground-b2", '{"answer":"fail"}', "--state-dir", sd]);
  drive(sd);
  check(queueStatus(sd, "ground-b2") === "failed" &&
    groundedEvents(sd, "ground-b2")
      .some((e) => e.event === "grounded-answer-failed"),
    `B OK: fail answer settles failed, grounded-answer-failed journaled`);
}

// ---------------------------------------------------------------- C. throw
{
  const sd = stateDirFor("throw");
  const r = runMode(sd, "ground-c1", "throw");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "throw-done" &&
    lines.includes("uncited-throw GroundedAnswerParked") &&
    lines.includes("uncited claim indexes [1]") &&
    lines.includes("unknown-only-throw GroundedAnswerParked") &&
    lines.includes("unknown source ids [doc-ghost]") &&
    lines.includes("clean ratio=1"),
    `C OK: onFail throw raises GroundedAnswerParked naming indexes + unknown ids, clean after (${lines.slice(0, 400)})`);
  check(!JSON.stringify(r.result).includes("RAW-UNCITED-CLAIM-TEXT") &&
    !JSON.stringify(groundedEvents(sd, "ground-c1")).includes("RAW-UNCITED-CLAIM-TEXT"),
    `C OK: raw claim text absent from throw + grounded-answer events`);
  const ev = groundedEvents(sd, "ground-c1");
  check(ev.filter((e) => e.event === "grounded-answer-failed").length === 2 &&
    ev.filter((e) => e.event === "grounded-answer-checked").length === 1,
    `C OK: throw path journals grounded-answer-failed per fail, checked for the clean call`);
}

// ---------------------------------------------------------------- D. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "ground-d1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("empty-claims GroundedAnswerRefusal") &&
    lines.includes("empty-sources GroundedAnswerRefusal") &&
    lines.includes("duplicate-source GroundedAnswerRefusal") && lines.includes("unique") &&
    lines.includes("ratio-too-high GroundedAnswerRefusal") && lines.includes("[0, 1]") &&
    lines.includes("ratio-negative GroundedAnswerRefusal") &&
    lines.includes("ratio-nan GroundedAnswerRefusal") &&
    lines.includes("secret-field GroundedAnswerRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-source-field GroundedAnswerRefusal") &&
    lines.includes("secret-claim-field GroundedAnswerRefusal") &&
    lines.includes("unknown-field GroundedAnswerRefusal") &&
    lines.includes("bad-onfail GroundedAnswerRefusal") &&
    lines.includes("empty-answer GroundedAnswerRefusal") &&
    lines.includes("bad-source-id GroundedAnswerRefusal") &&
    lines.includes("secret-source-id GroundedAnswerRefusal") &&
    lines.includes("claim-no-sourceids GroundedAnswerRefusal") &&
    lines.includes("too-many-claims GroundedAnswerRefusal") &&
    lines.includes("clean ratio=1 sources=doc-alpha,doc-beta"),
    `D OK: hostile specs refused named, clean call after works (${lines.slice(0, 600)})`);
  const ev = groundedEvents(sd, "ground-d1");
  check(ev.length === 1 && ev[0].event === "grounded-answer-checked",
    `D OK: only the clean call journaled (refusals passed nothing)`);
  const d = runMode(sd, "ground-d2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage GroundedAnswerRefusal") &&
    dlines.includes("direct-unknown-field GroundedAnswerRefusal") &&
    dlines.includes("direct-secret GroundedAnswerRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-empty-claims GroundedAnswerRefusal") &&
    dlines.includes("direct-duplicate-source GroundedAnswerRefusal") &&
    dlines.includes("direct-bad-ratio GroundedAnswerRefusal") &&
    dlines.includes("clean ratio=1"),
    `D OK: direct trap() garbage gets the same named refusals`);
  check(groundedEvents(sd, "ground-d2").length === 1,
    `D OK: direct refusals journaled no grounded-answer event`);
}

// ---------------------------------------------------------------- E. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "ground-e1", "kill").rc === 0, `E OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => groundedEvents(sd, "ground-e1").some((e) => e.event === "grounded-answer-checked"),
    60_000, "grounded-answer result journaled, slow exec running");
  check(saw, `E OK: grounded answer done + journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "ground-e1") !== "done") drv2 = drive(sd);
  const r = result(sd, "ground-e1");
  const ev = groundedEvents(sd, "ground-e1");
  check(drv2.rc === 0 && queueStatus(sd, "ground-e1") === "done" &&
    r.value === "kill:ratio=1:slow-done" &&
    ev.filter((e) => e.event === "grounded-answer-checked").length === 1,
    `E OK: restart completes exactly once, grounded-answer events journaled once (rc=${drv2.rc} status=${queueStatus(sd, "ground-e1")} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- F. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "ground-f1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "ground-f1") === "done" &&
    r.result?.value === "pass:Sky blue, water wet (ground-f1).:ratio=1:sources=doc-alpha,doc-beta:overridden=false:uncited=0",
    `F OK: mock leg — host-owned grounded answer passes identically (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
