#!/usr/bin/env bun
/**
 * Observation trap (PM sequence 2026-12-23d slice 6).
 *   A. Basic: metric + event with attributes round-trip,
 *      journal observation-recorded, timeline plain words
 *      queryable, observe list [--name] [--json] queries.
 *   B. Hostile: bad kind / metric no value / event no
 *      message / bad+secret name / secret+nonscalar
 *      attributes / secret+unknown field refused named
 *      ObservationRefusal, only clean observation
 *      recorded; direct-trap garbage same; list unknown
 *      run refused named.
 *   C. Cross-shift: driver SIGKILLed in slow exec after
 *      observations; restart completes exactly once,
 *      observations journaled once.
 *   D. Mock leg: host-owned observations identical.
 *   OBSERVATION_WORKDIR=<dir> bun tests/test-observation.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-observation.ts");
const WORKDIR = process.env.OBSERVATION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "observation-"));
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
function observationEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("observation-"));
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
  const r = runMode(sd, "obs-a1", "basic");
  check(queueStatus(sd, "obs-a1") === "done" &&
    String(r.result?.value).includes('metric:latency.ms=42ms:attrs={"route":"deploy","cached":true}') &&
    String(r.result?.value).includes('event:deploy.done:deploy finished for obs-a1:attrs={"region":"us-west"}'),
    `A OK: metric + event round-trip with attributes (${r.result?.value} ${r.err.slice(0, 200)})`);
  const ev = observationEvents(sd, "obs-a1");
  check(ev.length === 2 && ev.every((e) => e.event === "observation-recorded") &&
    ev[0].name === "latency.ms" && ev[0].value === 42 && ev[0].unit === "ms" &&
    ev[1].kind === "event" && typeof ev[0].observationId === "string",
    `A OK: observation-recorded journaled with fields`);
  const tl = cli(["timeline", "obs-a1", "--state-dir", sd]);
  check(tl.out.includes('observation metric "latency.ms" = 42 ms') &&
    tl.out.includes('observation event "deploy.done" — deploy finished for obs-a1'),
    `A OK: timeline names observations in plain words`);
  const list = cli(["observe", "list", "obs-a1", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.observations.length === 2 &&
    parsed.observations[0].name === "latency.ms",
    `A OK: observe list --json queries both observations`);
  const filtered = cli(["observe", "list", "obs-a1", "--name", "deploy.done", "--json", "--state-dir", sd]);
  const fparsed = JSON.parse(filtered.out);
  check(fparsed.observations.length === 1 && fparsed.observations[0].kind === "event",
    `A OK: observe list --name filters to the event`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "obs-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-kind ObservationRefusal") &&
    lines.includes("metric-no-value ObservationRefusal") &&
    lines.includes("event-no-message ObservationRefusal") &&
    lines.includes("bad-name ObservationRefusal") &&
    lines.includes("secret-name ObservationRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-attribute ObservationRefusal") &&
    lines.includes("nonscalar-attribute ObservationRefusal") &&
    lines.includes("secret-field ObservationRefusal") &&
    lines.includes("unknown-field ObservationRefusal") &&
    lines.includes("clean metric:clean.metric=7"),
    `B OK: hostile specs refused named, clean observation intact (${lines.slice(0, 700)})`);
  check(observationEvents(sd, "obs-b1").length === 1,
    `B OK: only the clean observation recorded`);
  const d = runMode(sd, "obs-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage ObservationRefusal") &&
    dlines.includes("direct-secret ObservationRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-kind ObservationRefusal") &&
    dlines.includes("clean event:direct.event:direct clean event"),
    `B OK: direct trap() garbage gets the same named refusals`);
  const unknown = cli(["observe", "list", "obs-ghost", "--state-dir", sd]);
  check(unknown.rc === 1 && `${unknown.out}${unknown.err}`.includes("no run obs-ghost"),
    `B OK: observe list unknown run refused named`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "obs-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => observationEvents(sd, "obs-c1").length >= 2,
    60_000, "observations recorded, slow exec running");
  check(saw, `C OK: observations journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "obs-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "obs-c1");
  const ev = observationEvents(sd, "obs-c1");
  check(drv2.rc === 0 && queueStatus(sd, "obs-c1") === "done" &&
    String(r.value).startsWith("kill:slow-done:metric:kill.metric=99count") &&
    ev.length === 2,
    `C OK: SIGKILL restart completes exactly once, observations journaled once (rc=${drv2.rc} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "obs-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "obs-d1") === "done" &&
    String(r.result?.value).includes("metric:latency.ms=42ms"),
    `D OK: mock leg — host-owned observations identical (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
