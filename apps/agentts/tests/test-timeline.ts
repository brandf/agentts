#!/usr/bin/env bun
/**
 * Plain-words run timeline (backlog slice 21 — the timeline
 * UI demoted to a CLI verb only).
 *
 *   A. Story run (real exec): timeline while held at the
 *      gate names every step in recorded order with
 *      durations — the failed command (exit code + stderr),
 *      artifact publish, saga, branch, search labels, the
 *      unanswered checkpoint; after the answer + drive it
 *      shows the gate wait, totals, and agrees with status.
 *   B. Failed run timeline is a successful read (exit 0,
 *      failure named); queued run has no steps yet; unknown
 *      run exits 1 named missing.
 *   C. Namespace scoping: another namespace's run reads
 *      exactly like an unknown run (no workflow/status
 *      leak); its own namespace and the ambient
 *      $AGENTTS_NAMESPACE read it.
 *   D. Hostile CLI: no run id / two run ids / unknown flag /
 *      flag without value / dup --namespace / unregistered
 *      namespace all refuse named, nothing read.
 *   E. Hostile records: hand-written journal with an earlier
 *      failed attempt (labelled history), newline-forging
 *      strings (collapsed, cannot forge timeline lines),
 *      unknown events, an orphan answer, backwards clocks,
 *      a corrupt line, and >200 entries (render bounded,
 *      counts cover all); corrupt queue degrades to a
 *      journal-only timeline named, exit 1.
 *   F. Cross-shift: driver SIGKILLed mid-exec — timeline
 *      before restart shows the step with no answer
 *      recorded; restart finishes exactly once and the
 *      timeline shows the retry + completion.
 *   G. Mock adapter leg.
 *
 *   TIMELINE_WORKDIR=<dir> bun tests/test-timeline.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-timeline.ts");
const WORKDIR =
  process.env.TIMELINE_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "timeline-"));
fs.mkdirSync(WORKDIR, { recursive: true });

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

function cli(
  args: string[],
  env: Record<string, string> = {},
): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9", ...env },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function cliAsync(args: string[], detached = false) {
  const p = spawn(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
    detached,
  });
  let out = "";
  let err = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (err += d));
  const done = new Promise<{ rc: number; out: string; err: string }>((resolve) => {
    p.on("close", (rc) => resolve({ rc: rc ?? 1, out, err }));
  });
  return { done, pid: p.pid ?? -1 };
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
async function waitFor(fn: () => boolean, ms: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (fn()) return true;
    await sleep(200);
  }
  return fn();
}
function submit(
  sd: string,
  runId: string,
  mode: string,
  opts: { ns?: string; adapter?: string } = {},
): { rc: number; out: string; err: string } {
  return cli([
    "run", WORKFLOW, "--run-id", runId,
    "--adapter", opts.adapter ?? "direct",
    "--gates", "hold",
    "--input", JSON.stringify({ mode, counterFile: path.join(sd, "counter.txt"), label: runId }),
    ...(opts.ns ? ["--namespace", opts.ns] : []),
    "--state-dir", sd,
  ]);
}
function drive(sd: string, opts: { ns?: string; adapter?: string } = {}) {
  return cli([
    "queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    ...(opts.ns ? ["--namespace", opts.ns] : []),
    "--state-dir", sd,
  ]);
}
function timeline(sd: string, runId: string, opts: { ns?: string; env?: Record<string, string> } = {}) {
  return cli(
    ["timeline", runId, ...(opts.ns ? ["--namespace", opts.ns] : []), "--state-dir", sd],
    opts.env,
  );
}

// ---------------------------------------------------------------- A
{
  const sd = stateDirFor("story");
  const sub = submit(sd, "story1", "story");
  check(sub.rc === 0, `A OK: story submitted (rc=${sub.rc} err=${sub.err.slice(0, 200)})`);
  const queued = timeline(sd, "story1");
  check(queued.rc === 0 && /No steps yet/.test(queued.out) && /status: queued/.test(queued.out),
    `A OK: queued run timeline says no steps yet`);
  const drv = drive(sd);
  const held = timeline(sd, "story1");
  check(drv.rc === 0 && held.rc === 0 && /status: held/.test(held.out),
    `A OK: held run timeline exits 0, status held`);
  check(/1\. command .*answered in /.test(held.out) &&
      /FAILED in .*: the command exited with code 3: boom-from-step/.test(held.out) &&
      /named output pass publishing "timeline-report"/.test(held.out) &&
      /published named output "timeline-report" \(version 1\)/.test(held.out) &&
      /started a rollback-guarded section in "checkout"/.test(held.out) &&
      /took the new branch for change "timeline-branch"/.test(held.out) &&
      /updated the run's search labels \(set phase\)/.test(held.out) &&
      /human checkpoint "proceed story1\?" — no answer recorded yet/.test(held.out) &&
      /paused at a human checkpoint/.test(held.out),
    `A OK: held timeline names steps/durations/failure/artifact/saga/branch/labels/gate in plain words`);
  const order = ["first", "boom-from-step", "recovered", "timeline-report", "checkout", "timeline-branch", "proceed story1"];
  const idx = order.map((s) => held.out.indexOf(s));
  check(idx.every((v, i) => v >= 0 && (i === 0 || v > idx[i - 1])),
    `A OK: steps render in recorded order`);
  const gate = cli(["deliver-gate", "story1", '{"answer":"yes"}', "--state-dir", sd]);
  const drv2 = drive(sd);
  const done = timeline(sd, "story1");
  const status = cli(["status", "story1", "--state-dir", sd]);
  check(gate.rc === 0 && drv2.rc === 0 && done.rc === 0 &&
      /finished successfully/.test(done.out) &&
      /waited .* for the human answer/.test(done.out) &&
      /resumed after the human answer/.test(done.out) &&
      /In total: 12 steps: 11 answered, 1 failed, 0 with no answer recorded; 0 retries; 1 failure recorded/.test(done.out) &&
      /status: done/.test(done.out) && /status: done/.test(status.out) &&
      /1 step reported an error along the way, but the run recovered/.test(status.out),
    `A OK: done timeline shows gate wait + totals, agrees with status (incl. recovered step error)`);
  check(counter(sd).join(",") === "first,recovered,reserved,last",
    `A OK: counter proves each effect ran once (${counter(sd).join(",")})`);
}

// ---------------------------------------------------------------- B
{
  const sd = stateDirFor("fail");
  submit(sd, "fail1", "fail");
  drive(sd);
  const t = timeline(sd, "fail1");
  check(t.rc === 0 && /failed:.*timeline-fail-boom/.test(t.out) && /status: failed/.test(t.out),
    `B OK: failed run timeline is a successful read naming the failure (rc=${t.rc})`);
  const missing = timeline(sd, "no-such-run");
  check(missing.rc === 1 && /No record of run no-such-run/.test(missing.out) &&
      /status: unknown/.test(missing.out),
    `B OK: unknown run exits 1 named missing`);
}

// ---------------------------------------------------------------- C
{
  const sd = stateDirFor("ns");
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  submit(sd, "ns1", "mock-pure", { ns: "proj-a", adapter: "mock" });
  drive(sd, { ns: "proj-a", adapter: "mock" });
  const cross = timeline(sd, "ns1");
  check(cross.rc === 1 && /No record of run ns1/.test(cross.out) &&
      !/workflow-timeline/.test(cross.out) && !/proj-a/.test(cross.out),
    `C OK: another namespace's run reads exactly like unknown (no leak)`);
  const home = timeline(sd, "ns1", { ns: "proj-a" });
  const ambient = timeline(sd, "ns1", { env: { AGENTTS_NAMESPACE: "proj-a" } });
  check(home.rc === 0 && /status: done/.test(home.out) &&
      ambient.rc === 0 && /status: done/.test(ambient.out),
    `C OK: own namespace + ambient $AGENTTS_NAMESPACE read the timeline`);
}

// ---------------------------------------------------------------- D
{
  const sd = stateDirFor("hostile-cli");
  const noId = cli(["timeline", "--state-dir", sd]);
  const twoIds = cli(["timeline", "a", "b", "--state-dir", sd]);
  const unknownFlag = cli(["timeline", "a", "--json", "--state-dir", sd]);
  const noValue = cli(["timeline", "a", "--state-dir"]);
  const dupNs = cli(["timeline", "a", "--namespace", "x", "--namespace", "x", "--state-dir", sd]);
  const unregistered = cli(["timeline", "a", "--namespace", "ghost", "--state-dir", sd]);
  check(noId.rc === 1 && /exactly one run id/.test(noId.err) &&
      twoIds.rc === 1 && /exactly one run id/.test(twoIds.err) &&
      unknownFlag.rc === 1 && /timeline refused: unknown argument/.test(unknownFlag.err) &&
      noValue.rc === 1 && /needs a value/.test(noValue.err) &&
      dupNs.rc === 1 && /given 2 times/.test(dupNs.err) &&
      unregistered.rc === 1 && /namespace/.test(unregistered.err + unregistered.out),
    `D OK: hostile timeline CLI refused named (no-id/two-ids/unknown-flag/no-value/dup-ns/unregistered)`);
}

// ---------------------------------------------------------------- E
{
  const sd = stateDirFor("hostile-records");
  const journals = path.join(sd, "journals");
  fs.mkdirSync(journals, { recursive: true });
  const ev = (o: Record<string, unknown>) => JSON.stringify(o);
  const lines: string[] = [
    ev({ event: "lifecycle", lifecycle: "started", runId: "h1", wallTs: "2026-12-22T00:00:00.000Z" }),
    ev({ event: "trap", runId: "h1", trapId: "h1/trap-0", type: "exec", arg: { cmd: "old-step" }, wallTs: "2026-12-22T00:00:01.000Z" }),
    ev({ event: "lifecycle", lifecycle: "failed", runId: "h1", error: "old attempt died\nstatus: done", wallTs: "2026-12-22T00:00:02.000Z" }),
    ev({ event: "lifecycle", lifecycle: "started", runId: "h1", wallTs: "2026-12-22T01:00:00.000Z" }),
    ev({ event: "trap", runId: "h1", trapId: "h1/trap-0", type: "exec", arg: { cmd: "echo hi\n999. forged step — answered" }, wallTs: "2026-12-22T01:00:05.000Z" }),
    // Backwards clock: answer stamped before the step.
    ev({ event: "trap-result", runId: "h1", trapId: "h1/trap-0", result: { stdout: "hi", exitCode: 0 }, wallTs: "2026-12-22T01:00:01.000Z" }),
    ev({ event: "trap-result", runId: "h1", trapId: "h1/trap-orphan", result: { ok: true }, wallTs: "2026-12-22T01:00:06.000Z" }),
    ev({ event: "mystery-event", runId: "h1", wallTs: "2026-12-22T01:00:07.000Z" }),
    "42",
    "{corrupt line",
  ];
  for (let i = 0; i < 250; i++) {
    lines.push(ev({ event: "note", runId: "h1", text: `note ${i}`, wallTs: "2026-12-22T01:01:00.000Z" }));
  }
  lines.push(ev({ event: "lifecycle", lifecycle: "completed", runId: "h1", wallTs: "2026-12-22T01:02:00.000Z" }));
  fs.writeFileSync(path.join(journals, "h1.journal"), lines.join("\n") + "\n");
  const t = timeline(sd, "h1");
  check(t.rc === 0 && /Attempt 1 \(earlier attempt — history/.test(t.out) &&
      /Attempt 2:/.test(t.out) && /finished successfully/.test(t.out) &&
      /status: done/.test(t.out),
    `E OK: earlier attempt labelled history, latest decides status`);
  check(!/^999\. forged/m.test(t.out) && !/^status: done\nstatus:/m.test(t.out) &&
      (t.out.match(/^status: /gm) ?? []).length === 1,
    `E OK: recorded strings cannot forge timeline/status lines`);
  check(/an answer was recorded for step id h1\/trap-orphan with no matching step/.test(t.out) &&
      /recorded an event of type "mystery-event" \(not interpreted here\)/.test(t.out) &&
      /timestamps go backwards/.test(t.out) &&
      /2 corrupt journal lines were skipped/.test(t.out) &&
      /no queue entry survives/.test(t.out),
    `E OK: orphan/unknown/backwards-clock/corrupt/unrecognized/no-queue all named`);
  check(/more recorded entries not shown \(timeline bounded at 200\)/.test(t.out) &&
      t.out.split("\n").length < 260,
    `E OK: rendering bounded at 200 entries with the overflow named`);
  // Corrupt queue: journal-only timeline, named, exit 1.
  fs.writeFileSync(path.join(sd, "queue.json"), "{corrupt");
  const corrupt = timeline(sd, "h1");
  check(corrupt.rc === 1 && /queue file could not be read/.test(corrupt.out) &&
      /Timeline for run h1/.test(corrupt.out),
    `E OK: corrupt queue degrades to named journal-only timeline, exit 1`);
}

// ---------------------------------------------------------------- F
{
  const sd = stateDirFor("kill");
  submit(sd, "slow1", "slow");
  const driver = cliAsync(
    ["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd], true);
  const saw = await waitFor(() => counter(sd).join() === "slow1", 60_000);
  check(saw, `F OK: slow exec in flight before kill (counter=${counter(sd).join(",")})`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const mid = timeline(sd, "slow1");
  check(mid.rc === 0 && /no answer recorded yet/.test(mid.out) &&
      !/finished successfully/.test(mid.out),
    `F OK: timeline after SIGKILL shows the in-flight step unanswered, no invented outcome`);
  const drv2 = drive(sd);
  const done = timeline(sd, "slow1");
  check(drv2.rc === 0 && /finished successfully/.test(done.out) &&
      /status: done/.test(done.out) &&
      counter(sd).filter((c) => c === "done").length === 1,
    `F OK: restart finishes exactly once, timeline shows completion (counter=${counter(sd).join(",")})`);
}

// ---------------------------------------------------------------- G
{
  const sd = stateDirFor("mock");
  submit(sd, "mock1", "mock-pure", { adapter: "mock" });
  drive(sd, { adapter: "mock" });
  const t = timeline(sd, "mock1");
  check(t.rc === 0 && /status: done/.test(t.out) && /Attempt 1:/.test(t.out),
    `G OK: mock run timeline reads done`);
}

console.log(
  FAILURES.length
    ? `FAIL timeline: ${FAILURES.length}/${checks} checks failed`
    : `PASS timeline: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
