#!/usr/bin/env bun
/**
 * Saga compensation hooks (backlog slice 17).
 *
 * saga(name, body): steps register compensation hooks as
 * they succeed (or before, with compensateOnFailure);
 * onCompensate registers bare rollback hooks. Any throw
 * inside the body runs every compensation in REVERSE
 * registration order, then rethrows the original error;
 * a compensation that throws never stops the rest and
 * surfaces as SagaError naming original + failures.
 * Host-owned marker traps journal saga-* transitions and
 * query lists them, on every adapter.
 *
 *   A. Success: value returns, zero compensations run,
 *      query/journal show begin/step/hook/done.
 *   B. Failure: exact reverse order notify,b,a; the failed
 *      step's own compensation does not run; original
 *      error rethrows unchanged.
 *   C. Compensation failure: remaining compensations still
 *      run; SagaError names original + failed hook.
 *   D. compensateOnFailure: partial step's hook runs with
 *      undefined, then earlier steps roll back.
 *   E. Nested sagas: inner rolls back i2,i1, then outer o1.
 *   F. Hostile: bad/duplicate names, non-function hooks,
 *      garbage compensateOnFailure, register-after-close,
 *      direct-trap garbage markers — refused named
 *      SagaRefusal, refused steps never run, no undo runs
 *      for the successful hostile saga.
 *   G. Cross-shift kill: driver SIGKILLed mid-compensation
 *      (undo-a in flight, undo-b complete); restart replays
 *      steps + completed compensation exactly once, resumes
 *      rollback, ends with the original error.
 *   H. Mock adapter: pure saga failure, markers journaled
 *      in reverse order — host-owned, adapter-independent.
 *   I. Cancellation: request-cancel child held at a gate
 *      inside its saga; delivered CancellationError rolls
 *      back step a and the child ends cancelled.
 *
 *   SAGA_WORKDIR=<dir> bun tests/test-saga.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-saga.ts");
const PARENT = path.join(ROOT, "tests", "workflows", "workflow-saga-parent.ts");
const WORKDIR = process.env.SAGA_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "saga-"));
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
function runWorkflow(
  sd: string,
  runId: string,
  mode: string,
  adapter = "direct",
  workflow = WORKFLOW,
  extra: object = {},
): any {
  const sub = cli([
    "run", workflow, "--run-id", runId, "--adapter", adapter,
    "--input", JSON.stringify({ mode, counterFile: path.join(sd, "counter.txt"), ...extra }),
    "--state-dir", sd,
  ]);
  if (sub.rc !== 0) return { __submitRc: sub.rc, __err: sub.err, __out: sub.out };
  const drv = cli(["queue", "run", "--adapter", adapter, "--state-dir", sd]);
  const res = cli(["result", runId, "--state-dir", sd]);
  try {
    const parsed = JSON.parse(res.out);
    return { ...("errorName" in parsed ? parsed : parsed.value ?? parsed.result ?? parsed), __driveRc: drv.rc, __driveErr: drv.err };
  } catch {
    return { __raw: res.out, __err: res.err, __rc: res.rc, __driveRc: drv.rc, __driveErr: drv.err };
  }
}
function query(sd: string, runId: string): any {
  const r = cli(["query", runId, "--state-dir", sd]);
  return r.rc === 0 ? JSON.parse(r.out) : null;
}
function sagaOps(sd: string, runId: string): string[] {
  return (query(sd, runId)?.sagas ?? []).map(
    (e: any) => `${e.op}${e.step ? `:${e.step}` : ""}`,
  );
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return true;
    await sleep(50);
  }
  check(false, `timeout waiting for: ${what}`);
  return false;
}

// ---------------------------------------------------------------- A+B
{
  const sd = stateDirFor("main");
  const ok = runWorkflow(sd, "ok1", "success");
  check(ok.value === "do-a+do-b" && !ok.errorName,
    `A OK: saga success returns body value (${JSON.stringify(ok.value)} ${ok.__driveErr ?? ""})`);
  check(JSON.stringify(counter(sd)) === JSON.stringify(["do-a", "do-b"]),
    `A OK: no compensation ran on success (counter=${counter(sd).join(",")})`);
  check(JSON.stringify(sagaOps(sd, "ok1")) ===
      JSON.stringify(["begin", "step:a", "hook:notify", "step:b", "done"]),
    `A OK: query lists saga transitions begin/step/hook/done (${sagaOps(sd, "ok1").join(",")})`);

  const sdB = stateDirFor("fail");
  const bad = runWorkflow(sdB, "fail1", "fail");
  check(bad.errorName === "Error" && /step c exploded/.test(bad.errorMessage ?? ""),
    `B OK: original error rethrows unchanged after rollback (${bad.errorName}: ${bad.errorMessage})`);
  check(JSON.stringify(counter(sdB)) ===
      JSON.stringify(["do-a", "do-b", "do-c", "undo-notify", "undo-b", "undo-a"]),
    `B OK: reverse compensation notify,b,a; failed step c not compensated (counter=${counter(sdB).join(",")})`);
  check(JSON.stringify(sagaOps(sdB, "fail1")) === JSON.stringify([
      "begin", "step:a", "step:b", "hook:notify",
      "compensate:notify", "compensated:notify",
      "compensate:b", "compensated:b",
      "compensate:a", "compensated:a", "failed",
    ]),
    `B OK: query/journal name the reverse rollback (${sagaOps(sdB, "fail1").join(",")})`);
  const q = query(sdB, "fail1");
  check(/compensated 3 step/.test(q?.sagas?.[q.sagas.length - 1]?.detail ?? ""),
    `B OK: failed marker detail names compensated count (${q?.sagas?.[q.sagas.length - 1]?.detail})`);
}

// ---------------------------------------------------------------- C+D+E
{
  const sd = stateDirFor("comp-fail");
  const r = runWorkflow(sd, "cf1", "comp-fail");
  check(r.errorName === "SagaError" && /step c exploded/.test(r.errorMessage ?? "") &&
      /undo-b broke/.test(r.errorMessage ?? ""),
    `C OK: SagaError names original + compensation failure (${r.errorName}: ${(r.errorMessage ?? "").slice(0, 200)})`);
  check(r.failures?.length === 1 && r.failures[0].name === "b",
    `C OK: SagaError.failures lists exactly b (${JSON.stringify(r.failures)})`);
  check(JSON.stringify(counter(sd)) ===
      JSON.stringify(["do-a", "do-b", "do-c", "undo-b", "undo-a"]),
    `C OK: a still compensated after b's compensation threw (counter=${counter(sd).join(",")})`);
  check(sagaOps(sd, "cf1").includes("compensation-failed:b"),
    `C OK: journal names compensation-failed:b (${sagaOps(sd, "cf1").join(",")})`);

  const sdD = stateDirFor("on-failure");
  const d = runWorkflow(sdD, "of1", "on-failure");
  check(/b half-applied/.test(d.errorMessage ?? "") &&
      JSON.stringify(counter(sdD)) ===
        JSON.stringify(["do-a", "do-b-partial", "undo-b-undefined", "undo-a"]),
    `D OK: compensateOnFailure hook ran with undefined, then a (counter=${counter(sdD).join(",")})`);

  const sdE = stateDirFor("nested");
  const e = runWorkflow(sdE, "nest1", "nested");
  check(/inner exploded/.test(e.errorMessage ?? "") &&
      JSON.stringify(counter(sdE)) === JSON.stringify([
        "do-o1", "do-i1", "do-i2", "undo-i2", "undo-i1", "undo-o1",
      ]),
    `E OK: nested rollback inner i2,i1 then outer o1 (counter=${counter(sdE).join(",")})`);
}

// ---------------------------------------------------------------- F
{
  const sd = stateDirFor("hostile");
  const r = runWorkflow(sd, "hostile1", "hostile");
  const notes: string[] = r.notes ?? [];
  const expect: [string, RegExp][] = [
    ["bad-saga-name", /SagaRefusal:.*invalid/],
    ["bad-body", /SagaRefusal:.*body must be a function/],
    ["duplicate", /SagaRefusal:.*already has a step\/hook named "a"/],
    ["bad-step-name", /SagaRefusal:.*invalid/],
    ["bad-compensate", /SagaRefusal:.*compensate must be a function/],
    ["bad-onfailure", /SagaRefusal:.*compensateOnFailure must be a boolean/],
    ["onfailure-no-hook", /SagaRefusal:.*without a compensate hook/],
    ["bad-hook", /SagaRefusal:.*must be a function/],
    ["duplicate-hook", /SagaRefusal:.*already has/],
    ["after-close-hook", /SagaRefusal:.*already closed/],
    ["after-close-step", /SagaRefusal:.*already closed/],
    ["direct-garbage-op", /SagaRefusal:.*op must be one of/],
    ["direct-unknown-field", /SagaRefusal:.*unknown field "bogus"/],
    ["direct-step-on-begin", /SagaRefusal:.*names no step/],
  ];
  for (const [label, re] of expect) {
    const note = notes.find((n) => n.startsWith(`${label}:`)) ?? "";
    check(re.test(note), `F OK: hostile ${label} refused named (${note.slice(0, 160)})`);
  }
  check(r.value === "hostile-done" &&
      JSON.stringify(counter(sd)) === JSON.stringify(["do-a"]),
    `F OK: refused steps never ran, successful saga ran no undo (counter=${counter(sd).join(",")})`);
  check(JSON.stringify(sagaOps(sd, "hostile1")) ===
      JSON.stringify(["begin", "step:a", "done"]),
    `F OK: garbage markers journaled no transition (${sagaOps(sd, "hostile1").join(",")})`);
}

// ---------------------------------------------------------------- G
{
  const sd = stateDirFor("kill");
  const sub = cli([
    "run", WORKFLOW, "--run-id", "kill1", "--adapter", "direct",
    "--input", JSON.stringify({ mode: "kill", counterFile: path.join(sd, "counter.txt") }),
    "--state-dir", sd,
  ]);
  check(sub.rc === 0, `G OK: kill leg submitted (${sub.rc} ${sub.err.trim().slice(0, 160)})`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--state-dir", sd], true);
  const saw = await waitFor(
    () => JSON.stringify(counter(sd)) ===
      JSON.stringify(["do-a", "do-b", "do-c", "undo-b", "undo-a"]),
    60_000,
    "undo-b complete, undo-a in flight",
  );
  check(saw, `G OK: rollback reached slow undo-a before the kill (counter=${counter(sd).join(",")})`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const q = query(sd, "kill1");
  check((q?.sagas ?? []).some((e: any) => e.op === "compensated" && e.step === "b"),
    `G OK: query after kill names compensated:b cross-shift (${sagaOps(sd, "kill1").join(",")})`);
  const drv2 = cli(["queue", "run", "--adapter", "direct", "--state-dir", sd]);
  const res = cli(["result", "kill1", "--state-dir", sd]);
  const parsed = JSON.parse(res.out);
  const value = "errorName" in parsed ? parsed : parsed.value ?? parsed.result ?? parsed;
  const lines = counter(sd);
  const count = (label: string) => lines.filter((l) => l === label).length;
  check(drv2.rc === 0 && /step c exploded/.test(value.errorMessage ?? ""),
    `G OK: restart finishes rollback, original error surfaces (${value.errorName}: ${value.errorMessage})`);
  check(count("do-a") === 1 && count("do-b") === 1 && count("do-c") === 1 && count("undo-b") === 1,
    `G OK: steps + completed compensation replayed exactly once, not re-executed (counter=${lines.join(",")})`);
  check(count("undo-a") >= 1 && lines[lines.length - 1] === "undo-a",
    `G OK: in-flight undo-a resumed at-least-once and finished last (counter=${lines.join(",")})`);
  check(sagaOps(sd, "kill1").filter((o) => o === "compensated:b").length === 1 &&
      sagaOps(sd, "kill1").filter((o) => o === "compensated:a").length === 1 &&
      sagaOps(sd, "kill1").includes("failed"),
    `G OK: saga transitions exactly once across the kill (${sagaOps(sd, "kill1").join(",")})`);
}

// ---------------------------------------------------------------- H
{
  const sd = stateDirFor("mock");
  const r = runWorkflow(sd, "mock1", "mock-pure", "mock");
  check(/pure failure/.test(r.errorMessage ?? "") && !r.value,
    `H OK: mock saga failure rethrows original (${r.errorName}: ${r.errorMessage})`);
  check(JSON.stringify(sagaOps(sd, "mock1")) === JSON.stringify([
      "begin", "step:a", "step:b",
      "compensate:b", "compensated:b",
      "compensate:a", "compensated:a", "failed",
    ]),
    `H OK: mock markers journaled reverse order — host-owned (${sagaOps(sd, "mock1").join(",")})`);
}

// ---------------------------------------------------------------- I
{
  const sd = stateDirFor("cancel");
  const sub = cli([
    "run", PARENT, "--run-id", "sp", "--adapter", "direct",
    "--owner", "lead-x",
    "--input", JSON.stringify({ counterFile: path.join(sd, "counter.txt") }),
    "--state-dir", sd,
  ]);
  check(sub.rc === 0, `I OK: saga parent submitted (${sub.rc} ${sub.err.trim().slice(0, 160)})`);
  cli(["queue", "run", "--adapter", "direct", "--state-dir", sd]);
  const childId = "sp/trap-0/child";
  check(query(sd, childId)?.status === "held" &&
      JSON.stringify(counter(sd)) === JSON.stringify(["do-a"]),
    `I OK: child held at gate inside saga after do-a (status=${query(sd, childId)?.status} counter=${counter(sd).join(",")})`);
  const cancel = cli(["cancel", "sp", "--owner", "lead-x", "--state-dir", sd]);
  check(cancel.rc === 0, `I OK: parent cancelled (${cancel.rc} ${cancel.err.trim().slice(0, 160)})`);
  cli(["queue", "run", "--adapter", "direct", "--state-dir", sd]);
  check(JSON.stringify(counter(sd)) === JSON.stringify(["do-a", "undo-a"]),
    `I OK: delivered cancellation rolled back step a, do-b never ran (counter=${counter(sd).join(",")})`);
  check(query(sd, childId)?.status === "cancelled",
    `I OK: child ends cancelled after rollback (status=${query(sd, childId)?.status})`);
  check(sagaOps(sd, childId).includes("compensated:a") &&
      sagaOps(sd, childId).includes("failed"),
    `I OK: child journal names compensated:a + failed (${sagaOps(sd, childId).join(",")})`);
}

console.log(
  FAILURES.length
    ? `FAIL saga: ${FAILURES.length}/${checks} checks failed`
    : `PASS saga: ${checks} checks OK`,
);
process.exit(FAILURES.length ? 1 : 0);
