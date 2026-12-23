#!/usr/bin/env bun
/**
 * Webhook event triggers (next-slices Dec 22, slice 2).
 *
 * `agentts webhook add <name> --run <workflow> [--event-type T]
 * [--require field:type,...] [--input template]
 * [--secret-env HOST_VAR]`, delivered by `agentts webhook
 * deliver <name> '<payload-json>'` or the worker server's
 * POST /webhook/<name>: the payload is validated, the
 * workflow starts exactly once per event id.
 *
 *   A. CLI delivery: type+require validation, template input
 *      {{payload.<path>}}, started run drives to done,
 *      provenance on the entry + query; duplicate delivery
 *      (same id, reordered keys) returns the existing run
 *      named, starts nothing; same id + different payload
 *      conflicts named.
 *   B. Payload-as-input + event-id derivation (payload.id,
 *      else payload hash): identical redelivery dedupes,
 *      changed payload is a new event.
 *   C. Signature: --secret-env HMAC-SHA256 over the raw
 *      payload — good signature starts, missing/wrong
 *      signature and unset secret env refuse named, the
 *      secret value is nowhere in the state dir.
 *   D. HTTP delivery through the worker server: 201 started,
 *      200 duplicate, 400 bad payload / unknown webhook
 *      named; the HTTP-started run drives to done.
 *   E. Hostile: bad JSON, non-object, oversize, wrong event
 *      type, missing/wrong-typed required field, garbage
 *      event id, unknown/disabled webhook, garbage creation
 *      flags, corrupt store — refused named, nothing started,
 *      lastError recorded.
 *   F. Namespace: webhooks are per-namespace; delivery in
 *      the wrong namespace refuses like unknown.
 *   G. Cross-shift SIGKILL: driver killed mid-exec on a
 *      webhook-started run — restart finishes exactly once,
 *      redelivery after the kill still dedupes.
 *   H. Mock leg.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-webhooks.ts
 *   (run.sh sets DURABLETS_HOST and runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-webhooks.ts");
const WORKDIR =
  process.env.WEBHOOKS_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "webhooks-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const PORT = 18996;

const FAILURES: string[] = [];
let checks = 0;
function check(cond: boolean, msg: string): void {
  checks++;
  if (cond) console.log(msg);
  else {
    console.log(`FAIL: ${msg}`);
    FAILURES.push(msg);
  }
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);

function cli(args: string[], env: Record<string, string> = {}): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9", ...env },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function stateDirFor(name: string): string {
  const d = path.join(WORKDIR, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function counter(sd: string): string[] {
  const p = path.join(sd, "counter.txt");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
}
function queueEntries(sd: string): any[] {
  const p = path.join(sd, "queue.json");
  if (!fs.existsSync(p)) return [];
  const q = JSON.parse(fs.readFileSync(p, "utf8"));
  return Array.isArray(q) ? q : q.entries;
}
function latestEntry(sd: string, runId: string): any {
  const es = queueEntries(sd).filter((e) => e.runId === runId);
  return es[es.length - 1];
}
function webhooks(sd: string): any[] {
  const p = path.join(sd, "webhooks.json");
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")).webhooks : [];
}
function drive(sd: string, opts: { ns?: string; adapter?: string } = {}) {
  return cli([
    "queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    ...(opts.ns ? ["--namespace", opts.ns] : []),
    "--state-dir", sd,
  ]);
}
function query(sd: string, runId: string): any {
  const r = cli(["query", runId, "--state-dir", sd]);
  try { return JSON.parse(r.out); } catch { return null; }
}
async function waitFor(fn: () => boolean, ms: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (fn()) return true;
    await sleep(200);
  }
  return fn();
}

// ---------------------------------------------------------------- A
{
  const sd = stateDirFor("a-cli");
  const template = JSON.stringify({
    counterFile: path.join(sd, "counter.txt"),
    label: "{{payload.repo}}:{{eventId}}",
  });
  const add = cli(["webhook", "add", "ci", "--run", WORKFLOW,
    "--event-type", "ci.failed", "--require", "id:string,repo:string,attempt:number",
    "--input", template, "--adapter", "direct", "--state-dir", sd]);
  check(add.rc === 0 && add.out.includes('webhook "ci"') && add.out.includes("POST /webhook/ci"),
    `A OK: webhook created named with both delivery paths (${add.out.trim()})`);
  const payload = JSON.stringify({ type: "ci.failed", id: "evt-1", repo: "agentts", attempt: 2 });
  const d1 = cli(["webhook", "deliver", "ci", payload, "--state-dir", sd]);
  const runId = /started (\S+)/.exec(d1.out)?.[1] ?? "";
  check(d1.rc === 0 && runId.startsWith("hook-ci-evt-1-") &&
    latestEntry(sd, runId)?.webhook?.eventId === "evt-1" &&
    latestEntry(sd, runId)?.webhook?.eventType === "ci.failed",
    `A OK: delivery started a deterministic run with provenance (${d1.out.trim()})`);
  drive(sd);
  check(latestEntry(sd, runId).status === "done" && counter(sd).join(",") === "agentts:evt-1",
    `A OK: template input substituted payload + eventId, run done (${counter(sd).join(",")})`);
  check(query(sd, runId)?.webhook?.webhook === "ci",
    `A OK: query carries webhook provenance`);
  // Duplicate: same event, keys reordered — same payload.
  const dup = cli(["webhook", "deliver", "ci",
    JSON.stringify({ attempt: 2, repo: "agentts", id: "evt-1", type: "ci.failed" }),
    "--state-dir", sd]);
  check(dup.rc === 0 && dup.out.includes("already delivered as run") &&
    dup.out.includes("duplicate delivery, nothing started") && counter(sd).length === 1 &&
    webhooks(sd)[0].fireCount === 1,
    `A OK: duplicate delivery deduped named, started nothing twice`);
  const conflict = cli(["webhook", "deliver", "ci",
    JSON.stringify({ type: "ci.failed", id: "evt-1", repo: "other", attempt: 3 }),
    "--state-dir", sd]);
  check(conflict.rc !== 0 && (conflict.err + conflict.out).includes("different payload") &&
    counter(sd).length === 1,
    `A OK: same event id + different payload conflicts named, nothing started`);
  const list = cli(["webhook", "list", "--state-dir", sd]);
  check(list.out.includes("enabled ci:") && list.out.includes("deliveries=1"),
    `A OK: webhook list names endpoint + deliveries (${list.out.trim()})`);
}

// ---------------------------------------------------------------- B
{
  const sd = stateDirFor("b-payload-input");
  cli(["webhook", "add", "plain", "--run", WORKFLOW, "--adapter", "direct", "--state-dir", sd]);
  const payload = JSON.stringify({ counterFile: path.join(sd, "counter.txt"), label: "plain-1" });
  const d1 = cli(["webhook", "deliver", "plain", payload, "--state-dir", sd]);
  const runId = /started (\S+)/.exec(d1.out)?.[1] ?? "";
  check(d1.rc === 0 && runId.startsWith("hook-plain-sha256-"),
    `B OK: no event id anywhere — payload hash is the event identity (${d1.out.trim()})`);
  const dup = cli(["webhook", "deliver", "plain", payload, "--state-dir", sd]);
  check(dup.out.includes("duplicate delivery"), `B OK: identical redelivery dedupes by payload hash`);
  drive(sd);
  check(latestEntry(sd, runId).status === "done" && counter(sd).join(",") === "plain-1",
    `B OK: payload-as-input run done`);
  const changed = cli(["webhook", "deliver", "plain",
    JSON.stringify({ counterFile: path.join(sd, "counter.txt"), label: "plain-2" }),
    "--state-dir", sd]);
  check(changed.rc === 0 && changed.out.includes("started hook-plain-sha256-") &&
    !changed.out.includes(runId),
    `B OK: changed payload is a new event, new run`);
  // payload.id derivation + explicit --event-id wins.
  const withId = cli(["webhook", "deliver", "plain",
    JSON.stringify({ counterFile: path.join(sd, "counter.txt"), label: "plain-3" }),
    "--event-id", "explicit-9", "--state-dir", sd]);
  check(withId.out.includes('event "explicit-9" started hook-plain-explicit-9-'),
    `B OK: explicit --event-id names the event + run`);
  drive(sd);
  check(counter(sd).join(",") === "plain-1,plain-2,plain-3",
    `B OK: each distinct event executed exactly once (${counter(sd).join(",")})`);
}

// ---------------------------------------------------------------- C
{
  const sd = stateDirFor("c-signature");
  const secret = "test-secret-value-never-stored";
  const env = { HOOK_SECRET: secret };
  const add = cli(["webhook", "add", "signed", "--run", WORKFLOW, "--adapter", "direct",
    "--secret-env", "HOOK_SECRET",
    "--input", JSON.stringify({ counterFile: path.join(sd, "counter.txt"), label: "signed-{{eventId}}" }),
    "--state-dir", sd], env);
  check(add.rc === 0 && add.out.includes("signature required (secret from $HOOK_SECRET)"),
    `C OK: signed webhook created, secret referenced by env name only`);
  const payload = JSON.stringify({ id: "sig-1" });
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  const unsigned = cli(["webhook", "deliver", "signed", payload, "--state-dir", sd], env);
  check(unsigned.rc !== 0 && (unsigned.err + unsigned.out).includes("requires an HMAC-SHA256 signature") &&
    queueEntries(sd).length === 0,
    `C OK: unsigned delivery refused named, nothing started`);
  const wrong = cli(["webhook", "deliver", "signed", payload,
    "--signature", "0".repeat(64), "--state-dir", sd], env);
  check(wrong.rc !== 0 && (wrong.err + wrong.out).includes("does not verify") &&
    queueEntries(sd).length === 0,
    `C OK: wrong signature refused named, nothing started`);
  const noEnv = cli(["webhook", "deliver", "signed", payload,
    "--signature", sig, "--state-dir", sd], { HOOK_SECRET: "" });
  check(noEnv.rc !== 0 && (noEnv.err + noEnv.out).includes("HOOK_SECRET is not set"),
    `C OK: unset secret env refuses named (fail closed)`);
  const good = cli(["webhook", "deliver", "signed", payload,
    "--signature", `sha256=${sig}`, "--state-dir", sd], env);
  check(good.rc === 0 && good.out.includes("started hook-signed-sig-1-"),
    `C OK: valid signature (sha256= prefixed) starts the run`);
  drive(sd);
  check(counter(sd).join(",") === "signed-sig-1", `C OK: signed run executed`);
  const grep = spawnSync("grep", ["-r", secret, sd], { encoding: "utf8" });
  check(grep.status !== 0, `C OK: secret value nowhere in the state dir`);
}

// ---------------------------------------------------------------- D
{
  const sd = stateDirFor("d-http");
  cli(["webhook", "add", "http-ci", "--run", WORKFLOW, "--adapter", "direct",
    "--event-type", "push", "--require", "id:string",
    "--input", JSON.stringify({ counterFile: path.join(sd, "counter.txt"), label: "http-{{eventId}}" }),
    "--state-dir", sd]);
  const server = spawn(BUN, [path.join(ROOT, "src", "agentts-worker.ts"),
    "--state-dir", sd, "--port", String(PORT)], {
    env: { ...process.env },
    stdio: ["ignore", "ignore", "ignore"],
  });
  try {
    const up = await waitFor(() => {
      try {
        const r = spawnSync("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}",
          `http://127.0.0.1:${PORT}/health`], { encoding: "utf8" });
        return r.stdout === "200";
      } catch { return false; }
    }, 60_000);
    check(up, `D OK: worker server up on ${PORT}`);
    const post = async (name: string, body: string, headers: Record<string, string> = {}) => {
      const res = await fetch(`http://127.0.0.1:${PORT}/webhook/${name}`, {
        method: "POST", headers: { "content-type": "application/json", ...headers }, body,
      });
      return { status: res.status, body: await res.json().catch(() => null) as any };
    };
    const payload = JSON.stringify({ type: "push", id: "http-1" });
    const first = await post("http-ci", payload);
    check(first.status === 201 && first.body?.duplicate === false &&
      String(first.body?.runId).startsWith("hook-http-ci-http-1-"),
      `D OK: HTTP delivery 201 started (${JSON.stringify(first.body)})`);
    const dup = await post("http-ci", payload);
    check(dup.status === 200 && dup.body?.duplicate === true && dup.body?.runId === first.body?.runId,
      `D OK: HTTP redelivery 200 duplicate, same run`);
    const bad = await post("http-ci", JSON.stringify({ type: "push" }));
    check(bad.status === 400 && String(bad.body?.error).includes('missing required field "id"'),
      `D OK: HTTP bad payload 400 named (${bad.body?.error})`);
    const unknown = await post("nope", payload);
    check(unknown.status === 400 && String(unknown.body?.error).includes('no webhook "nope"'),
      `D OK: HTTP unknown webhook 400 named`);
    const headerId = await post("http-ci", JSON.stringify({ type: "push", id: "ignored" }),
      { "x-agentts-event-id": "header-7" });
    check(headerId.status === 201 && headerId.body?.eventId === "header-7",
      `D OK: X-AgentTS-Event-Id header names the event`);
  } finally {
    try { server.kill("SIGKILL"); } catch { /* already gone */ }
  }
  drive(sd);
  check(counter(sd).sort().join(",") === "http-header-7,http-http-1",
    `D OK: HTTP-started runs drive to done exactly once (${counter(sd).join(",")})`);
}

// ---------------------------------------------------------------- E
{
  const sd = stateDirFor("e-hostile");
  cli(["webhook", "add", "guarded", "--run", WORKFLOW, "--adapter", "direct",
    "--event-type", "push", "--require", "id:string,count:number,meta.repo:string",
    "--input", JSON.stringify({ counterFile: path.join(sd, "counter.txt"), label: "guarded" }),
    "--state-dir", sd]);
  const cases: [string, string, string][] = [
    ["bad JSON", "{nope", "not valid JSON"],
    ["array payload", "[1,2]", "must be a JSON object"],
    ["wrong event type", JSON.stringify({ type: "pull", id: "x", count: 1, meta: { repo: "r" } }), "does not match"],
    ["missing required", JSON.stringify({ type: "push", count: 1, meta: { repo: "r" } }), 'missing required field "id"'],
    ["wrong-typed required", JSON.stringify({ type: "push", id: "x", count: "one", meta: { repo: "r" } }), 'must be number'],
    ["missing nested required", JSON.stringify({ type: "push", id: "x", count: 1, meta: {} }), 'missing required field "meta.repo"'],
    ["garbage event id", JSON.stringify({ type: "push", id: "bad\nid", count: 1, meta: { repo: "r" } }), "event id"],
  ];
  for (const [name, payload, needle] of cases) {
    const r = cli(["webhook", "deliver", "guarded", payload, "--state-dir", sd]);
    check(r.rc !== 0 && (r.err + r.out).includes(needle) && queueEntries(sd).length === 0,
      `E OK: ${name} refused named, nothing started`);
  }
  const oversize = cli(["webhook", "deliver", "guarded",
    JSON.stringify({ type: "push", id: "big", count: 1, meta: { repo: "r" }, blob: "x".repeat(70_000) }),
    "--state-dir", sd]);
  check(oversize.rc !== 0 && (oversize.err + oversize.out).includes("max 65536"),
    `E OK: oversize payload refused named`);
  check(String(webhooks(sd)[0]?.lastError).includes("max 65536"),
    `E OK: refusal recorded as webhook lastError`);
  const unknown = cli(["webhook", "deliver", "ghost", "{}", "--state-dir", sd]);
  check(unknown.rc !== 0 && (unknown.err + unknown.out).includes('no webhook "ghost"'),
    `E OK: unknown webhook refused named`);
  cli(["webhook", "disable", "guarded", "--state-dir", sd]);
  const disabled = cli(["webhook", "deliver", "guarded",
    JSON.stringify({ type: "push", id: "x", count: 1, meta: { repo: "r" } }), "--state-dir", sd]);
  check(disabled.rc !== 0 && (disabled.err + disabled.out).includes("is disabled") &&
    queueEntries(sd).length === 0,
    `E OK: disabled webhook refuses delivery named`);
  cli(["webhook", "enable", "guarded", "--state-dir", sd]);
  const createCases: [string, string[]][] = [
    ["garbage name", ["webhook", "add", "bad name!", "--run", WORKFLOW]],
    ["missing workflow", ["webhook", "add", "z", "--run", path.join(sd, "nope.ts")]],
    ["dup name", ["webhook", "add", "guarded", "--run", WORKFLOW]],
    ["garbage require", ["webhook", "add", "z", "--run", WORKFLOW, "--require", "id:uuid"]],
    ["secret value not name", ["webhook", "add", "z", "--run", WORKFLOW, "--secret-env", "hunter2!"]],
    ["garbage placeholder", ["webhook", "add", "z", "--run", WORKFLOW, "--input", '{"label":"{{payload}}"}']],
    ["dup flag", ["webhook", "add", "z", "--run", WORKFLOW, "--run", WORKFLOW]],
    ["unknown subcommand", ["webhook", "frobnicate"]],
  ];
  for (const [name, args] of createCases) {
    const r = cli([...args, "--state-dir", sd]);
    check(r.rc !== 0 && (r.err + r.out).includes("webhook refused") && webhooks(sd).length === 1,
      `E OK: create ${name} refused named, store unchanged`);
  }
  // Workflow input type is the final validator.
  cli(["webhook", "add", "typed", "--run", WORKFLOW, "--adapter", "direct", "--state-dir", sd]);
  const badInput = cli(["webhook", "deliver", "typed",
    JSON.stringify({ counterFile: 123, label: "x" }), "--event-id", "typed-1", "--state-dir", sd]);
  check(badInput.rc !== 0 && (badInput.err + badInput.out).includes("failed to start") &&
    queueEntries(sd).length === 0,
    `E OK: payload the workflow input type refuses starts nothing, named`);
  // Corrupt store fails closed.
  const goodStore = fs.readFileSync(path.join(sd, "webhooks.json"), "utf8");
  fs.writeFileSync(path.join(sd, "webhooks.json"), "{corrupt");
  const list = cli(["webhook", "list", "--state-dir", sd]);
  check(list.rc !== 0 && (list.err + list.out).includes("corrupt"),
    `E OK: corrupt store refuses list named`);
  fs.writeFileSync(path.join(sd, "webhooks.json"), goodStore);
}

// ---------------------------------------------------------------- F
{
  const sd = stateDirFor("f-namespace");
  cli(["namespace", "add", "proj", "--state-dir", sd]);
  const add = cli(["webhook", "add", "projhook", "--run", WORKFLOW, "--adapter", "direct",
    "--input", JSON.stringify({ counterFile: path.join(sd, "counter.txt"), label: "proj-{{eventId}}" }),
    "--namespace", "proj", "--state-dir", sd]);
  check(add.rc === 0, `F OK: webhook created in namespace proj`);
  const cross = cli(["webhook", "deliver", "projhook", JSON.stringify({ id: "f-1" }), "--state-dir", sd]);
  check(cross.rc !== 0 && (cross.err + cross.out).includes('no webhook "projhook"') &&
    queueEntries(sd).length === 0,
    `F OK: delivery in the wrong namespace refuses like unknown`);
  const good = cli(["webhook", "deliver", "projhook", JSON.stringify({ id: "f-1" }),
    "--namespace", "proj", "--state-dir", sd]);
  check(good.rc === 0 && good.out.includes("started hook-proj-projhook-f-1-"),
    `F OK: delivery at home starts a namespace-scoped run (${good.out.trim()})`);
  drive(sd, { ns: "proj" });
  check(counter(sd).join(",") === "proj-f-1", `F OK: proj drive completes the webhook run`);
}

// ---------------------------------------------------------------- G
{
  const sd = stateDirFor("g-kill");
  cli(["webhook", "add", "slowhook", "--run", WORKFLOW, "--adapter", "direct",
    "--input", JSON.stringify({
      counterFile: path.join(sd, "counter.txt"), label: "slow-{{eventId}}", mode: "slow",
    }),
    "--state-dir", sd]);
  const payload = JSON.stringify({ id: "g-1" });
  const d1 = cli(["webhook", "deliver", "slowhook", payload, "--state-dir", sd]);
  const runId = /started (\S+)/.exec(d1.out)?.[1] ?? "";
  const driver = spawn(BUN, [path.join(ROOT, "src", "cli.ts"),
    "queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd], {
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
    detached: true, stdio: ["ignore", "ignore", "ignore"],
  });
  const saw = await waitFor(() => counter(sd).includes("slow-g-1"), 60_000);
  check(saw, `G OK: webhook run slow exec in flight before kill`);
  try { process.kill(-(driver.pid ?? -1), "SIGKILL"); } catch { /* already gone */ }
  await sleep(300);
  const redeliver = cli(["webhook", "deliver", "slowhook", payload, "--state-dir", sd]);
  check(redeliver.out.includes("duplicate delivery, nothing started"),
    `G OK: redelivery after the kill still dedupes`);
  drive(sd);
  check(latestEntry(sd, runId).status === "done" &&
    counter(sd).filter((c) => c === "done").length === 1,
    `G OK: restart finishes exactly once (counter=${counter(sd).join(",")})`);
}

// ---------------------------------------------------------------- H
{
  const sd = stateDirFor("h-mock");
  cli(["webhook", "add", "mockhook", "--run", WORKFLOW, "--adapter", "mock",
    "--input", JSON.stringify({
      counterFile: path.join(sd, "counter.txt"), label: "mock-{{eventId}}", mode: "mock-pure",
    }),
    "--state-dir", sd]);
  const d1 = cli(["webhook", "deliver", "mockhook", JSON.stringify({ id: "m-1" }), "--state-dir", sd]);
  const runId = /started (\S+)/.exec(d1.out)?.[1] ?? "";
  drive(sd, { adapter: "mock" });
  check(d1.rc === 0 && latestEntry(sd, runId).status === "done",
    `H OK: mock leg — webhook starts, mock drive completes`);
}

console.log(
  FAILURES.length
    ? `FAIL webhooks: ${FAILURES.length}/${checks} checks failed`
    : `PASS webhooks: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
