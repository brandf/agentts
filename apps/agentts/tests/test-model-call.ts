#!/usr/bin/env bun
/**
 * Model-call trap (PM sequence 2026-12-23c slice 1).
 *   A. Registry CLI: add/list/remove, dup/unknown-flag/missing
 *      --cmd refused named, namespace-scoped (provider
 *      invisible cross-namespace), corrupt registry fails
 *      closed.
 *   B. Basic call: request JSON stdin (model/prompt/system/
 *      temperature/maxTokens) -> {text, usage}, attempts +
 *      done journaled with usage, events carry no prompt,
 *      timeline plain words; no-usage provider -> usage null.
 *   C. Retry: flaky provider succeeds attempt 3 (counter
 *      proves 3 runs); always-failing and garbage-output
 *      providers throw ModelCallFailed named after 2
 *      attempts, journaled failed.
 *   D. Cache: first cache:true runs (count 1), second run
 *      hit named cacheHit with cached usage, provider does
 *      not run (count stays 1).
 *   E. Hostile: unknown provider / secret-named field / bad
 *      temperature / bad maxTokens / empty prompt / bad
 *      model / bad retry + direct-trap unknown-field/secret/
 *      bad-provider/bad-temperature refused named
 *      ModelCallRefusal, clean call after still works, no
 *      model-call-done for refusals.
 *   F. Cross-shift: driver SIGKILLed in slow exec after the
 *      model result journaled; restart completes, provider
 *      ran exactly once.
 *   G. Mock leg: host-owned, real provider under mock adapter.
 *   MODEL_CALL_WORKDIR=<dir> bun tests/test-model-call.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-model-call.ts");
const WORKDIR = process.env.MODEL_CALL_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "model-call-"));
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
function journalRaw(sd: string, runId: string): string {
  const p = path.join(sd, "journals", `${runId}.journal`);
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
}
function journalEvents(sd: string, runId: string): any[] {
  return journalRaw(sd, runId).split("\n").filter(Boolean)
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
// Provider scripts (operator-registered commands). The flaky
// and count providers take the counter file path as the prompt.
const scripts = stateDirFor("scripts");
function providerScript(name: string, body: string): string {
  const p = path.join(scripts, name);
  fs.writeFileSync(p, body); fs.chmodSync(p, 0o755); return p;
}
const echoProvider = providerScript("echo-provider.sh",
  `#!/bin/sh\ninput=$(cat)\nmodel=$(printf '%s' "$input" | sed -n 's/.*"model":"\\([^"]*\\)".*/\\1/p')\nprompt=$(printf '%s' "$input" | sed -n 's/.*"prompt":"\\([^"]*\\)".*/\\1/p')\nsys=no; printf '%s' "$input" | grep -q '"system":' && sys=yes\ntemp=no; printf '%s' "$input" | grep -q '"temperature":0.5' && temp=yes\nmaxtok=no; printf '%s' "$input" | grep -q '"maxTokens":64' && maxtok=yes\nprintf '{"text":"%s|%s|sys-%s|temp-%s|maxtok-%s","usage":{"inputTokens":11,"outputTokens":7}}' "$model" "$prompt" "$sys" "$temp" "$maxtok"\n`);
const flakyProvider = providerScript("flaky-provider.sh",
  `#!/bin/sh\ninput=$(cat)\ncf=$(printf '%s' "$input" | sed -n 's/.*"prompt":"\\([^"]*\\)".*/\\1/p')\nprintf 'try\\n' >> "$cf"\ntries=$(wc -l < "$cf" | tr -d ' ')\nif [ "$tries" -lt 3 ]; then printf 'not yet\\n' >&2; exit 1; fi\nprintf '{"text":"tries=%s","usage":{"inputTokens":3,"outputTokens":%s}}' "$tries" "$tries"\n`);
const failProvider = providerScript("fail-provider.sh",
  `#!/bin/sh\ncat >/dev/null\nprintf 'provider down\\n' >&2\nexit 3\n`);
const garbageProvider = providerScript("garbage-provider.sh",
  `#!/bin/sh\ncat >/dev/null\nprintf '{"nope":1}'\n`);
const countProvider = providerScript("count-provider.sh",
  `#!/bin/sh\ninput=$(cat)\ncf=$(printf '%s' "$input" | sed -n 's/.*"prompt":"\\([^"]*\\)".*/\\1/p')\nprintf 'count\\n' >> "$cf"\nc=$(wc -l < "$cf" | tr -d ' ')\nprintf '{"text":"count=%s","usage":{"inputTokens":5,"outputTokens":2}}' "$c"\n`);
const nousageProvider = providerScript("nousage-provider.sh",
  `#!/bin/sh\ncat >/dev/null\nprintf '{"text":"bare"}'\n`);
function registerProviders(sd: string, namespace?: string): void {
  for (const [name, cmd] of [["echo-provider", echoProvider], ["flaky-provider", flakyProvider],
    ["fail-provider", failProvider], ["garbage-provider", garbageProvider],
    ["count-provider", countProvider], ["nousage-provider", nousageProvider]] as const) {
    const r = cli(["provider", "add", name, "--cmd", cmd,
      ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
    if (r.rc !== 0) check(false, `register ${name}: ${r.err}`);
  }
}

// ---------------------------------------------------------------- A. registry
{
  const sd = stateDirFor("registry");
  registerProviders(sd);
  const list = cli(["provider", "list", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.providers.length === 6 && parsed.providers[0].name === "count-provider",
    `A OK: provider list names 6 registered providers`);
  const dup = cli(["provider", "add", "echo-provider", "--cmd", echoProvider, "--state-dir", sd]);
  check(dup.rc === 1 && dup.err.includes("already exists"), `A OK: duplicate provider refused named`);
  const noCmd = cli(["provider", "add", "x-provider", "--state-dir", sd]);
  check(noCmd.rc === 1 && noCmd.err.includes("needs --cmd"), `A OK: add without --cmd refused named`);
  const badFlag = cli(["provider", "add", "x-provider", "--cmd", echoProvider, "--bogus", "1", "--state-dir", sd]);
  check(badFlag.rc === 1 && badFlag.err.includes("unknown flag"), `A OK: unknown flag refused named`);
  const rm = cli(["provider", "remove", "fail-provider", "--state-dir", sd]);
  const rmAgain = cli(["provider", "remove", "fail-provider", "--state-dir", sd]);
  check(rm.rc === 0 && rmAgain.rc === 1 && rmAgain.err.includes("no provider"),
    `A OK: remove works once, second remove refused named`);
  cli(["provider", "add", "fail-provider", "--cmd", failProvider, "--state-dir", sd]);
  // Namespace scope: providers registered in default are invisible in proj-a.
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  const crossList = cli(["provider", "list", "--json", "--namespace", "proj-a", "--state-dir", sd]);
  check(JSON.parse(crossList.out).providers.length === 0,
    `A OK: provider registry is namespace-scoped (proj-a sees none)`);
  // Corrupt registry fails closed.
  const sd2 = stateDirFor("corrupt");
  fs.mkdirSync(path.join(sd2, "providers"), { recursive: true });
  fs.writeFileSync(path.join(sd2, "providers", "default.json"), "{not json");
  const corrupt = cli(["provider", "list", "--state-dir", sd2]);
  check(corrupt.rc === 1 && corrupt.err.includes("corrupt"),
    `A OK: corrupt provider registry fails closed named`);
}

// ---------------------------------------------------------------- B. basic
{
  const sd = stateDirFor("basic"); registerProviders(sd);
  const r = runMode(sd, "model-b1", "basic");
  check(queueStatus(sd, "model-b1") === "done" &&
    r.result?.value === "echo-provider:test-model-1|hello-model-b1|sys-yes|temp-yes|maxtok-yes:usage11/7:attempts1:cachefalse",
    `B OK: typed model call request->text+usage (${r.err.slice(0, 200)})`);
  const ev = journalEvents(sd, "model-b1").filter((e) => String(e.event).startsWith("model-call-"));
  check(ev.map((e) => e.event).join(",") === "model-call-attempt,model-call-done" &&
    ev[1].provider === "echo-provider" && ev[1].model === "test-model-1" &&
    ev[1].usage?.inputTokens === 11 && ev[1].usage?.outputTokens === 7 &&
    ev[1].cacheHit === false && typeof ev[1].requestHash === "string",
    `B OK: attempt + done journaled with usage`);
  check(!JSON.stringify(ev).includes("hello-model-b1"),
    `B OK: model-call events carry no prompt text (request hash only)`);
  const tl = cli(["timeline", "model-b1", "--state-dir", sd]);
  check(tl.out.includes("model finished") && tl.out.includes("echo-provider") &&
    tl.out.includes("11 in / 7 out"),
    `B OK: timeline names the model call + usage in plain words`);
  const n = runMode(sd, "model-b2", "nousage");
  check(n.result?.value === "nousage:bare:usagenull" &&
    journalEvents(sd, "model-b2").some((e) => e.event === "model-call-done" && e.usage === null),
    `B OK: provider without usage -> usage null named unknown, never zeros`);
}

// ---------------------------------------------------------------- C. retry/fail
{
  const sd = stateDirFor("retry"); registerProviders(sd);
  const r = runMode(sd, "model-c1", "retry");
  check(r.result?.value === "retry:tries=3:attempts3" && counter(sd).length === 3,
    `C OK: retry policy re-runs flaky provider to success on attempt 3`);
  const attempts = journalEvents(sd, "model-c1").filter((e) => e.event === "model-call-attempt");
  check(attempts.length === 3 && attempts[0].failure && attempts[2].exitCode === 0 &&
    attempts[2].usage?.outputTokens === 3,
    `C OK: every attempt journaled with failure/success + usage`);
  const f = runMode(sd, "model-c2", "fail");
  check(f.result?.value === "fail-caught" &&
    String(f.result?.lines?.[0]).includes("ModelCallFailed") &&
    String(f.result?.lines?.[0]).includes("after 2 attempt"),
    `C OK: exhausting attempts throws ModelCallFailed named (${f.result?.lines?.[0]})`);
  check(journalEvents(sd, "model-c2").some((e) => e.event === "model-call-failed" && e.attempts === 2),
    `C OK: model-call-failed journaled`);
  const g = runMode(sd, "model-c3", "garbage");
  check(g.result?.value === "garbage-caught" &&
    String(g.result?.lines?.[0]).includes("ModelCallFailed") &&
    String(g.result?.lines?.[0]).includes("not {text"),
    `C OK: garbage provider output is a failed attempt, exhaust named (${g.result?.lines?.[0]})`);
}

// ---------------------------------------------------------------- D. cache
{
  const sd = stateDirFor("cache"); registerProviders(sd);
  const first = runMode(sd, "model-d1", "cache");
  const second = runMode(sd, "model-d2", "cache");
  check(first.result?.value === "cache:count=1:usage5/2:attempts1:hitfalse" &&
    second.result?.value === "cache:count=1:usage5/2:attempts0:hittrue" && counter(sd).length === 1,
    `D OK: cache hit named with cached usage, provider did not re-run (counter=1)`);
  const ev = journalEvents(sd, "model-d2").filter((e) => e.event === "model-call-done");
  check(ev.length === 1 && ev[0].cacheHit === true && typeof ev[0].cacheKey === "string" &&
    ev[0].usage?.inputTokens === 5,
    `D OK: journal names the cache hit + key + usage`);
}

// ---------------------------------------------------------------- E. hostile
{
  const sd = stateDirFor("hostile"); registerProviders(sd);
  const r = runMode(sd, "model-e1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("unknown-provider ModelCallRefusal") && lines.includes("not registered") &&
    lines.includes("secret-field ModelCallRefusal") && lines.includes("secret-named") &&
    lines.includes("bad-temperature ModelCallRefusal") &&
    lines.includes("bad-max-tokens ModelCallRefusal") &&
    lines.includes("empty-prompt ModelCallRefusal") &&
    lines.includes("bad-model ModelCallRefusal") &&
    lines.includes("bad-retry ModelCallRefusal") &&
    lines.includes("clean test-model-1|clean|"),
    `E OK: hostile calls refused named, clean call after works (${lines.slice(0, 400)})`);
  const done = journalEvents(sd, "model-e1").filter((e) => e.event === "model-call-done");
  check(done.length === 1, `E OK: only the clean call journaled done (refusals ran nothing)`);
  const d = runMode(sd, "model-e2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-unknown-field ModelCallRefusal") &&
    dlines.includes("direct-secret ModelCallRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-provider ModelCallRefusal") &&
    dlines.includes("direct-bad-temperature ModelCallRefusal") &&
    dlines.includes("clean test-model-1|clean|"),
    `E OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- F. kill cross-shift
{
  const sd = stateDirFor("kill"); registerProviders(sd);
  check(submit(sd, "model-f1", "kill").rc === 0, `F OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => journalEvents(sd, "model-f1").some((e) => e.event === "model-call-done") && counter(sd).length === 1,
    60_000, "model result journaled, slow exec running");
  check(saw, `F OK: model done + journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "model-f1") !== "done") drv2 = drive(sd);
  const r = result(sd, "model-f1");
  check(drv2.rc === 0 && queueStatus(sd, "model-f1") === "done" &&
    r.value === "kill:count=1:slow-done" && counter(sd).length === 1,
    `F OK: restart completes exactly once, journaled model result not re-run (rc=${drv2.rc} status=${queueStatus(sd, "model-f1")} value=${r.value} counter=${counter(sd).length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- G. mock
{
  const sd = stateDirFor("mock"); registerProviders(sd);
  const r = runMode(sd, "model-g1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "model-g1") === "done" &&
    r.result?.value === "echo-provider:test-model-1|hello-model-g1|sys-yes|temp-yes|maxtok-yes:usage11/7:attempts1:cachefalse",
    `G OK: mock leg — host-owned provider really runs (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
