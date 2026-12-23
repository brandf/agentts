#!/usr/bin/env bun
/**
 * Guardrail trap (PM sequence 2026-12-23c slice 2).
 *   A. Pass + redact: clean text returns checked rule names;
 *      redact rules replace every match (custom + default
 *      replacement) with per-rule counts, guardrail-redacted
 *      journaled rule+count+direction+hash (matched content
 *      absent from guardrail events), guardrail-checked
 *      journaled, timeline plain words.
 *   B. Block: block match throws GuardrailBlocked naming
 *      rule + direction (input default, output named),
 *      blocked text absent from the result, the throw, the
 *      guardrail events, and the trap-dispatched records;
 *      guardrail-blocked journaled rule+direction+matches+
 *      sha256 only; clean call after still passes; timeline
 *      names the block.
 *   C. Order: rules apply in order to the evolving text —
 *      redact-then-block-on-the-marker blocks,
 *      redact-then-block-on-the-original passes.
 *   D. Hostile: invalid regex / empty rules / duplicate rule
 *      / bad action / secret-named field (top + rule) / bad
 *      direction / pattern+text caps / block replacement /
 *      oversize replacement / unknown field / non-string
 *      text / too many rules / secret rule name / empty
 *      pattern + direct-trap garbage refused named
 *      GuardrailRefusal, nothing passes (only the clean call
 *      journals guardrail-checked).
 *   E. Cross-shift: driver SIGKILLed in slow exec after the
 *      guardrail result journaled; restart completes,
 *      guardrail events journaled exactly once.
 *   F. Mock leg: host-owned, same redaction under mock.
 *   GUARDRAIL_WORKDIR=<dir> bun tests/test-guardrail.ts
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-guardrail.ts");
const WORKDIR = process.env.GUARDRAIL_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "guardrail-"));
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
function guardrailEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("guardrail-"));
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

// ---------------------------------------------------------------- A. pass/redact
{
  const sd = stateDirFor("basic");
  const p = runMode(sd, "guard-a1", "pass");
  check(queueStatus(sd, "guard-a1") === "done" &&
    p.result?.value === "pass:hello guard-a1, all clean:checked=no-email,no-blocked-word:redactions=0",
    `A OK: clean output text passes with checked rule names (${p.err.slice(0, 200)})`);
  const pev = guardrailEvents(sd, "guard-a1");
  check(pev.length === 1 && pev[0].event === "guardrail-checked" &&
    pev[0].direction === "output" && pev[0].checked.join(",") === "no-email,no-blocked-word" &&
    pev[0].redactionCount === 0 && typeof pev[0].textHash === "string",
    `A OK: guardrail-checked journaled direction + checked + hash`);
  const r = runMode(sd, "guard-a2", "redact");
  check(r.result?.value ===
    "redact:mail [EMAIL] or [EMAIL], card [REDACTED] end:counts=no-email=2,no-card=1:checked=no-email,no-card,no-blocked-word",
    `A OK: redact replaces every match, custom + default replacement, counts named (${r.result?.value})`);
  const rev = guardrailEvents(sd, "guard-a2");
  check(rev.map((e) => e.event).join(",") ===
      "guardrail-redacted,guardrail-redacted,guardrail-checked" &&
    rev[0].rule === "no-email" && rev[0].count === 2 && rev[0].direction === "input" &&
    rev[1].rule === "no-card" && rev[1].count === 1 &&
    rev[2].redactionCount === 3,
    `A OK: guardrail-redacted journaled per rule with count + direction (input default)`);
  check(!JSON.stringify(rev).includes("bob@example.com") &&
    !JSON.stringify(rev).includes("1234-5678"),
    `A OK: guardrail events carry no matched content (rule + count + hash only)`);
  const tl = cli(["timeline", "guard-a2", "--state-dir", sd]);
  check(tl.out.includes("guardrail redacted 2 match(es) in input text") &&
    tl.out.includes('rule "no-email"') && tl.out.includes("guardrail checked input text"),
    `A OK: timeline names redaction + check in plain words`);
}

// ---------------------------------------------------------------- B. block
{
  const sd = stateDirFor("block");
  const r = runMode(sd, "guard-b1", "block");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "block-done" &&
    lines.includes('block-input GuardrailBlocked: guardrail rule "no-launch-code" blocked input text') &&
    lines.includes('block-output GuardrailBlocked: guardrail rule "no-launch-code" blocked output text') &&
    lines.includes("(2 match(es)") && lines.includes("clean clean after block"),
    `B OK: block throws GuardrailBlocked naming rule + direction, clean call after passes (${lines.slice(0, 300)})`);
  check(!JSON.stringify(r.result).includes("BLOCKED-SECRET"),
    `B OK: blocked text absent from the returned result + throw`);
  const ev = guardrailEvents(sd, "guard-b1");
  const blocked = ev.filter((e) => e.event === "guardrail-blocked");
  const wantHash = crypto.createHash("sha256")
    .update("the launch code is BLOCKED-SECRET-XYZ today").digest("hex");
  check(blocked.length === 2 && blocked[0].rule === "no-launch-code" &&
    blocked[0].direction === "input" && blocked[0].matches === 1 &&
    blocked[0].textHash === wantHash &&
    blocked[1].direction === "output" && blocked[1].matches === 2,
    `B OK: guardrail-blocked journaled rule + direction + matches + sha256 only`);
  const dispatched = journalEvents(sd, "guard-b1")
    .filter((e) => e.event === "trap-dispatched" && e.type === "guardrail");
  check(!JSON.stringify(ev).includes("BLOCKED-SECRET") &&
    !JSON.stringify(dispatched).includes("BLOCKED-SECRET"),
    `B OK: blocked text absent from guardrail events + trap-dispatched records`);
  const tl = cli(["timeline", "guard-b1", "--state-dir", sd]);
  check(tl.out.includes("guardrail BLOCKED output text") &&
    tl.out.includes('rule "no-launch-code"') && !tl.out.includes("BLOCKED-SECRET"),
    `B OK: timeline names the block in plain words, no blocked text`);
}

// ---------------------------------------------------------------- C. order
{
  const sd = stateDirFor("order");
  const r = runMode(sd, "guard-c1", "order");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "order-done" &&
    lines.includes('redact-then-block-marker GuardrailBlocked: guardrail rule "no-marker"') &&
    lines.includes("redacted-passes say the **** please"),
    `C OK: rules apply in order to the evolving text (${lines.slice(0, 300)})`);
  const ev = guardrailEvents(sd, "guard-c1");
  check(ev.filter((e) => e.event === "guardrail-blocked").length === 1 &&
    ev.filter((e) => e.event === "guardrail-checked").length === 1 &&
    ev.filter((e) => e.event === "guardrail-redacted").length === 1,
    `C OK: blocked pipeline journals no partial redaction (atomic), passing one journals both`);
}

// ---------------------------------------------------------------- D. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "guard-d1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("invalid-regex GuardrailRefusal") && lines.includes("invalid regex") &&
    lines.includes("empty-rules GuardrailRefusal") &&
    lines.includes("duplicate-rule GuardrailRefusal") && lines.includes("unique") &&
    lines.includes("bad-action GuardrailRefusal") &&
    lines.includes("secret-field GuardrailRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-rule-field GuardrailRefusal") &&
    lines.includes("bad-direction GuardrailRefusal") &&
    lines.includes("pattern-too-long GuardrailRefusal") && lines.includes("512") &&
    lines.includes("text-too-long GuardrailRefusal") && lines.includes("32768") &&
    lines.includes("block-replacement GuardrailRefusal") &&
    lines.includes("replacement-too-long GuardrailRefusal") &&
    lines.includes("unknown-field GuardrailRefusal") &&
    lines.includes("non-string-text GuardrailRefusal") &&
    lines.includes("too-many-rules GuardrailRefusal") &&
    lines.includes("secret-rule-name GuardrailRefusal") &&
    lines.includes("empty-pattern GuardrailRefusal") &&
    lines.includes("clean clean hi checked=ok-rule"),
    `D OK: hostile specs refused named, clean call after works (${lines.slice(0, 500)})`);
  const ev = guardrailEvents(sd, "guard-d1");
  check(ev.length === 1 && ev[0].event === "guardrail-checked",
    `D OK: only the clean call journaled (refusals passed nothing)`);
  const d = runMode(sd, "guard-d2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage GuardrailRefusal") &&
    dlines.includes("direct-unknown-field GuardrailRefusal") &&
    dlines.includes("direct-secret GuardrailRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-empty-rules GuardrailRefusal") &&
    dlines.includes("direct-invalid-regex GuardrailRefusal") &&
    dlines.includes("direct-bad-action GuardrailRefusal") &&
    dlines.includes("clean clean hi"),
    `D OK: direct trap() garbage gets the same named refusals`);
  check(guardrailEvents(sd, "guard-d2").length === 1,
    `D OK: direct refusals journaled no guardrail event`);
}

// ---------------------------------------------------------------- E. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "guard-e1", "kill").rc === 0, `E OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => guardrailEvents(sd, "guard-e1").some((e) => e.event === "guardrail-checked"),
    60_000, "guardrail result journaled, slow exec running");
  check(saw, `E OK: guardrail done + journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "guard-e1") !== "done") drv2 = drive(sd);
  const r = result(sd, "guard-e1");
  const ev = guardrailEvents(sd, "guard-e1");
  check(drv2.rc === 0 && queueStatus(sd, "guard-e1") === "done" &&
    r.value === "kill:mail [EMAIL] before the kill:slow-done" &&
    ev.filter((e) => e.event === "guardrail-checked").length === 1 &&
    ev.filter((e) => e.event === "guardrail-redacted").length === 1,
    `E OK: restart completes exactly once, guardrail events journaled once (rc=${drv2.rc} status=${queueStatus(sd, "guard-e1")} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- F. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "guard-f1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "guard-f1") === "done" &&
    r.result?.value ===
      "redact:mail [EMAIL] or [EMAIL], card [REDACTED] end:counts=no-email=2,no-card=1:checked=no-email,no-card,no-blocked-word",
    `F OK: mock leg — host-owned guardrail redacts identically (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
