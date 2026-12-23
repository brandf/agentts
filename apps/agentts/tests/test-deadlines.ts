#!/usr/bin/env bun
/**
 * Deadline-forecast alerts (next-slices Dec 22, slice 3).
 *
 * `agentts run <wf> --deadline-in 30m --warn-before 5m`,
 * `agentts deadline <runId> ...`, `agentts forecast [check]`:
 * ETA from profiler rates (median duration + trap rate of
 * the workflow's completed runs), at-risk / forecast-miss /
 * overdue alerts fire once per escalation BEFORE the miss —
 * journal deadline-alert + deadline-forecast event (an
 * automation rule chains on it: the agent is notified) +
 * entry record + watchdog listing.
 *
 * History is seeded as completed runs with recorded journals
 * (60s wall, 10 traps — the profiler's own measures), so
 * the forecast math is deterministic: a live run with a
 * 30s deadline forecasts ETA start+60s = forecast-miss
 * while the deadline is still ahead.
 *
 *   A. Forecast-miss pre-miss: alert fires on forecast
 *      check (exit 2), journal + entry + automation chain
 *      (agent notified, triggered run completes), second
 *      check does not re-alert; escalation to overdue
 *      alerts again; query/forecast JSON carry ETA+basis.
 *   B. At-risk (ETA inside warn window), on-track (far
 *      deadline, no alert, exit 0), settled (beat deadline).
 *   C. Unknown ETA: no history — named unknown, never
 *      invented; deadline inside warn window still alerts
 *      at-risk on the unknown basis.
 *   D. Hostile: garbage ISO/duration, both deadline forms,
 *      dup flags, warn-only, unknown/terminal/cross-
 *      namespace deadline set, forecast of a run with no
 *      deadline — refused named, nothing written.
 *   E. Drive-time check: queue run fires the alert before
 *      driving (no separate forecast check needed).
 *   F. Cross-shift SIGKILL: deadline + alert survive the
 *      kill in a fresh process, restart completes once.
 *   G. Mock leg.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-deadlines.ts
 *   (run.sh sets DURABLETS_HOST and runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-deadlines.ts");
const WORKDIR =
  process.env.DEADLINES_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "deadlines-"));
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

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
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
function journalEvents(sd: string, runId: string): any[] {
  const p = path.join(sd, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}
function drive(sd: string, opts: { adapter?: string } = {}) {
  return cli(["queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    "--state-dir", sd]);
}
function submit(sd: string, runId: string, mode: string, extra: string[] = [], adapter = "direct") {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", adapter, "--gates", "hold",
    "--input", JSON.stringify({ mode, counterFile: path.join(sd, "counter.txt"), label: runId }),
    ...extra, "--state-dir", sd]);
}
function forecastJson(sd: string, runId: string): any {
  const r = cli(["forecast", runId, "--json", "--state-dir", sd]);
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

/** Seed completed-run history: two done runs of WORKFLOW
 * with 60s journal wall spans and 10 traps each — the
 * profiler rates the forecast reads. */
function seedHistory(sd: string): void {
  const journals = path.join(sd, "journals");
  fs.mkdirSync(journals, { recursive: true });
  const entries: any[] = [];
  for (const id of ["hist-1", "hist-2"]) {
    const t0 = Date.now() - 3600_000;
    const lines: string[] = [
      JSON.stringify({ event: "lifecycle", lifecycle: "started", runId: id, wallTs: new Date(t0).toISOString() }),
    ];
    for (let i = 0; i < 10; i++) {
      lines.push(JSON.stringify({
        event: "trap", runId: id, trapId: `${id}/trap-${i}`, type: "exec",
        wallTs: new Date(t0 + (i + 1) * 5000).toISOString(),
      }));
      lines.push(JSON.stringify({
        event: "trap-result", runId: id, trapId: `${id}/trap-${i}`,
        wallTs: new Date(t0 + (i + 1) * 5000 + 100).toISOString(),
      }));
    }
    lines.push(JSON.stringify({
      event: "lifecycle", lifecycle: "completed", runId: id,
      wallTs: new Date(t0 + 60_000).toISOString(),
    }));
    fs.writeFileSync(path.join(journals, `${id}.journal`), lines.join("\n") + "\n");
    entries.push({
      runId: id, workflowPath: WORKFLOW, adapter: "direct", status: "done",
      enqueuedAt: new Date(t0 - 1000).toISOString(),
    });
  }
  fs.writeFileSync(path.join(sd, "queue.json"), JSON.stringify(entries, null, 2));
}

// ---------------------------------------------------------------- A
{
  const sd = stateDirFor("a-miss");
  seedHistory(sd);
  const rule = cli(["automation", "add", "deadline-watch", "--on", "deadline-forecast",
    "--run", WORKFLOW, "--adapter", "direct",
    "--input", JSON.stringify({
      counterFile: path.join(sd, "counter.txt"), label: "alert-{{runId}}", mode: "exec",
    }),
    "--state-dir", sd]);
  check(rule.rc === 0, `A OK: automation rule chains on deadline-forecast (${rule.out.trim()})`);
  const sub = submit(sd, "dl-a1", "gate", ["--deadline-in", "30s", "--warn-before", "10s"]);
  check(sub.rc === 0 && sub.out.includes("deadline:") &&
    !!latestEntry(sd, "dl-a1").deadline?.at,
    `A OK: deadline recorded at submit (${sub.out.trim().split("\n").join(" | ")})`);
  const before = Date.now();
  const f = forecastJson(sd, "dl-a1");
  check(f?.level === "forecast-miss" && f?.historyRuns === 2 &&
    f?.expectedDurationMs === 60000 && f?.expectedTraps === 10 && f?.slackMs > 0 &&
    String(f?.basis).includes("median duration 60000ms"),
    `A OK: ETA from profiler rates forecasts the miss pre-miss (${JSON.stringify(f)})`);
  check(Date.parse(f.deadline) > before, `A OK: deadline still ahead when the forecast fires`);
  const chk = cli(["forecast", "check", "--state-dir", sd]);
  check(chk.rc === 2 && chk.out.includes("forecast-miss dl-a1") &&
    chk.out.includes("ALERT forecast-miss"),
    `A OK: forecast check alerts pre-miss, exit 2 (${chk.out.trim().split("\n").join(" | ")})`);
  const alerts = journalEvents(sd, "dl-a1").filter((e) => e.event === "deadline-alert");
  check(alerts.length === 1 && alerts[0].level === "forecast-miss" &&
    latestEntry(sd, "dl-a1").deadlineAlert?.level === "forecast-miss",
    `A OK: alert journaled + recorded on the entry`);
  const triggered = queueEntries(sd).find((e) => e.automation?.rule === "deadline-watch");
  check(!!triggered && triggered.automation.event === "deadline-forecast",
    `A OK: agent notified — automation rule started ${triggered?.runId}`);
  const chk2 = cli(["forecast", "check", "--state-dir", sd]);
  check(chk2.rc === 2 && !chk2.out.includes("ALERT") &&
    journalEvents(sd, "dl-a1").filter((e) => e.event === "deadline-alert").length === 1,
    `A OK: second check does not re-alert the same level`);
  const wd = cli(["watchdog", "--json", "--state-dir", sd]);
  check(wd.out.includes("deadlineAlerts") && wd.out.includes("dl-a1"),
    `A OK: watchdog lists the standing deadline alert`);
  drive(sd);
  check(counter(sd).includes("alert-dl-a1") && latestEntry(sd, "dl-a1").status === "held",
    `A OK: notified run completes; the at-risk run is held at its gate (${counter(sd).join(",")})`);
  // Escalate to overdue by moving the deadline into the past.
  const past = new Date(Date.now() - 1000).toISOString();
  const set = cli(["deadline", "dl-a1", "--deadline", past, "--state-dir", sd]);
  check(set.rc === 0 && set.out.includes("deadline set"), `A OK: deadline moved named`);
  const chk3 = cli(["forecast", "check", "--state-dir", sd]);
  const alerts3 = journalEvents(sd, "dl-a1").filter((e) => e.event === "deadline-alert");
  check(chk3.rc === 2 && chk3.out.includes("ALERT overdue") && alerts3.length === 2 &&
    alerts3[1].level === "overdue",
    `A OK: escalation to overdue alerts again, once`);
  const q = cli(["query", "dl-a1", "--state-dir", sd]);
  const qj = JSON.parse(q.out);
  check(qj.deadline?.at === past && qj.deadlineAlert?.level === "overdue" &&
    qj.forecast?.level === "overdue",
    `A OK: query carries deadline + alert + forecast`);
}

// ---------------------------------------------------------------- B
{
  const sd = stateDirFor("b-levels");
  seedHistory(sd);
  submit(sd, "dl-b-risk", "gate", ["--deadline-in", "90s", "--warn-before", "40s"]);
  const risk = forecastJson(sd, "dl-b-risk");
  check(risk?.level === "at-risk" && risk?.slackMs < 0,
    `B OK: ETA inside the warn window is at-risk (${risk?.level} slack=${risk?.slackMs})`);
  submit(sd, "dl-b-track", "gate", ["--deadline-in", "10m", "--warn-before", "1m"]);
  const track = forecastJson(sd, "dl-b-track");
  check(track?.level === "on-track" && !!track?.eta,
    `B OK: far deadline is on-track with an ETA`);
  const chk = cli(["forecast", "check", "--state-dir", sd]);
  check(chk.rc === 2 && chk.out.includes("ALERT at-risk") && !chk.out.includes("ALERT on-track"),
    `B OK: check alerts only the at-risk run`);
  // Settled: completes before its deadline.
  submit(sd, "dl-b-done", "exec", ["--deadline-in", "10m"]);
  drive(sd);
  const settled = forecastJson(sd, "dl-b-done");
  check(latestEntry(sd, "dl-b-done").status === "done" && settled?.level === "settled" &&
    String(settled?.basis).includes("settled before the deadline"),
    `B OK: settled run reports beating its deadline (${settled?.basis})`);
  const list = cli(["forecast", "--state-dir", sd]);
  check(list.out.includes("dl-b-risk") && list.out.includes("dl-b-track"),
    `B OK: forecast lists every deadline-carrying run`);
}

// ---------------------------------------------------------------- C
{
  const sd = stateDirFor("c-unknown");
  submit(sd, "dl-c1", "gate", ["--deadline-in", "10m", "--warn-before", "1m"]);
  const f = forecastJson(sd, "dl-c1");
  check(f?.level === "unknown" && f?.eta === null &&
    String(f?.basis).includes("ETA unknown, not invented"),
    `C OK: no history — ETA unknown named, never invented`);
  const chk = cli(["forecast", "check", "--state-dir", sd]);
  check(chk.rc === 0 && !chk.out.includes("ALERT"),
    `C OK: unknown + far deadline does not alert, exit 0`);
  submit(sd, "dl-c2", "gate", ["--deadline-in", "60s", "--warn-before", "5m"]);
  const chk2 = cli(["forecast", "check", "--state-dir", sd]);
  check(chk2.rc === 2 && chk2.out.includes("ALERT at-risk") &&
    chk2.out.includes("ETA unknown"),
    `C OK: unknown ETA inside the warn window alerts at-risk`);
}

// ---------------------------------------------------------------- D
{
  const sd = stateDirFor("d-hostile");
  submit(sd, "dl-d1", "gate");
  const cases: [string, string[]][] = [
    ["garbage ISO", ["run", WORKFLOW, "--run-id", "dl-d-bad", "--adapter", "direct",
      "--input", JSON.stringify({ mode: "exec", counterFile: path.join(sd, "counter.txt"), label: "x" }),
      "--deadline", "next-tuesday"]],
    ["garbage duration", ["deadline", "dl-d1", "--deadline-in", "soon"]],
    ["both forms", ["deadline", "dl-d1", "--deadline", "2027-01-01T00:00:00Z", "--deadline-in", "5m"]],
    ["warn only", ["deadline", "dl-d1", "--warn-before", "5m"]],
    ["dup flag", ["deadline", "dl-d1", "--deadline-in", "5m", "--deadline-in", "6m"]],
    ["missing value", ["deadline", "dl-d1", "--deadline-in"]],
    ["unknown run", ["deadline", "ghost", "--deadline-in", "5m"]],
    ["forecast no deadline", ["forecast", "dl-d1"]],
    ["forecast unknown run", ["forecast", "ghost"]],
  ];
  for (const [name, args] of cases) {
    const r = cli([...args, "--state-dir", sd]);
    check(r.rc !== 0 && (r.err + r.out).includes("deadline refused") &&
      !latestEntry(sd, "dl-d1").deadline && !latestEntry(sd, "dl-d-bad"),
      `D OK: ${name} refused named, nothing written`);
  }
  // Terminal run refuses a deadline.
  submit(sd, "dl-d-done", "exec");
  drive(sd);
  const term = cli(["deadline", "dl-d-done", "--deadline-in", "5m", "--state-dir", sd]);
  check(term.rc !== 0 && (term.err + term.out).includes("already done"),
    `D OK: deadline on a terminal run refused named`);
  // Cross-namespace set refuses like unknown.
  cli(["namespace", "add", "proj", "--state-dir", sd]);
  const cross = cli(["deadline", "dl-d1", "--deadline-in", "5m",
    "--namespace", "proj", "--state-dir", sd]);
  check(cross.rc !== 0 && (cross.err + cross.out).includes("no run dl-d1"),
    `D OK: cross-namespace deadline set refused like unknown`);
  // Clear works and re-arms.
  cli(["deadline", "dl-d1", "--deadline-in", "5m", "--state-dir", sd]);
  check(!!latestEntry(sd, "dl-d1").deadline, `D OK: deadline set on a live run`);
  const cleared = cli(["deadline", "dl-d1", "--clear", "--state-dir", sd]);
  check(cleared.rc === 0 && !latestEntry(sd, "dl-d1").deadline,
    `D OK: deadline cleared named`);
}

// ---------------------------------------------------------------- E
{
  const sd = stateDirFor("e-drive-check");
  seedHistory(sd);
  submit(sd, "dl-e1", "gate", ["--deadline-in", "30s", "--warn-before", "10s"]);
  const drv = drive(sd);
  check(drv.err.includes("deadline-forecast: run dl-e1 forecast-miss") &&
    journalEvents(sd, "dl-e1").some((e) => e.event === "deadline-alert"),
    `E OK: queue run fires the pre-miss alert before driving, no separate check`);
  check(latestEntry(sd, "dl-e1").status === "held",
    `E OK: the run still drives (alert does not block work)`);
}

// ---------------------------------------------------------------- F
{
  const sd = stateDirFor("f-kill");
  seedHistory(sd);
  submit(sd, "dl-f-slow", "slow", ["--deadline-in", "30s", "--warn-before", "10s"]);
  const driver = spawn(BUN, [path.join(ROOT, "src", "cli.ts"),
    "queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd], {
    env: { ...process.env, AGENTTS_WORKER_SERVER: "http://127.0.0.1:9" },
    detached: true, stdio: ["ignore", "ignore", "ignore"],
  });
  const saw = await waitFor(() => counter(sd).includes("dl-f-slow"), 60_000);
  check(saw, `F OK: slow exec in flight before kill`);
  try { process.kill(-(driver.pid ?? -1), "SIGKILL"); } catch { /* already gone */ }
  await sleep(300);
  const f = forecastJson(sd, "dl-f-slow");
  check(f?.level === "forecast-miss" &&
    latestEntry(sd, "dl-f-slow").deadlineAlert?.level === "forecast-miss",
    `F OK: deadline + alert record survive the kill, forecast reads cross-shift`);
  drive(sd);
  check(latestEntry(sd, "dl-f-slow").status === "done" &&
    counter(sd).filter((c) => c === "done").length === 1 &&
    journalEvents(sd, "dl-f-slow").some((e) => e.event === "deadline-alert"),
    `F OK: restart finishes exactly once, alert journal record restored (counter=${counter(sd).join(",")})`);
}

// ---------------------------------------------------------------- G
{
  const sd = stateDirFor("g-mock");
  submit(sd, "dl-g-mock", "mock-pure", ["--deadline-in", "10m"], "mock");
  const f = forecastJson(sd, "dl-g-mock");
  check(f?.level === "unknown" && f?.eta === null,
    `G OK: mock run forecast unknown with no history, named`);
  drive(sd, { adapter: "mock" });
  check(latestEntry(sd, "dl-g-mock").status === "done" &&
    forecastJson(sd, "dl-g-mock")?.level === "settled",
    `G OK: mock leg completes, forecast settles`);
}

console.log(
  FAILURES.length
    ? `FAIL deadlines: ${FAILURES.length}/${checks} checks failed`
    : `PASS deadlines: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
