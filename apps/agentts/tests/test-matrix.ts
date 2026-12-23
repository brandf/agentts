#!/usr/bin/env bun
/**
 * Matrix fanout (backlog slice 10).
 *
 * `matrix(axes, fn, { maxParallel, failFast })` in src/agentts.ts
 * (all 3 copies): cartesian product of the axes, one branch per
 * cell, waves of at most maxParallel branches, collect-all
 * outcomes by default, fail-fast throw + sibling cancellation +
 * later waves never start when failFast is true.
 *
 *   U. Unit (fake `all` recording wave widths): cell order and
 *      naming, collect vs fail-fast shapes, wave bounds (absent /
 *      1 / over-large maxParallel), first-failure naming with the
 *      original error name preserved, sibling + later cells never
 *      run, undefined return and non-Error throws named,
 *      CancellationError unwrapped, combo mutation isolation,
 *      hostile axis values quoted in names, and the hostile
 *      validation battery — every refusal named, fn never called,
 *      no wave started.
 *   A. Collect e2e, cross-shift: submit / drive / result in fresh
 *      CLI processes; 2x2 variant x prompt at maxParallel 2, one
 *      cell fails, three outcomes survive in cell order, counter
 *      file proves each cell ran exactly once, journal forks are
 *      two waves of two branches, failFast false.
 *   B. Fail-fast values e2e: 2x3 at maxParallel 3 returns bare
 *      cells in order; journal forks are two waves of three,
 *      failFast true.
 *   C. Fail-fast throw e2e: [bad, sibling, later1, later2] at
 *      maxParallel 2 — bad throws named, sibling cancelled in
 *      the join journal, later wave never forks, counter proves
 *      only bad ran.
 *   D. Decide cells at maxParallel 1: four waves of one branch,
 *      every outcome ok with a declared option.
 *   E. Nested matrix: inner fanout inside outer cells completes,
 *      counter proves all four leaf cells ran once.
 *   F. Hostile e2e: invalid matrices refused named in-engine,
 *      counter untouched, zero forks in the journal.
 *   G. Mutate e2e: fn mutating its combo copy cannot rewrite the
 *      returned cell name/combo.
 *
 *   DURABLETS_HOST=<built C host> bun tests/test-matrix.ts
 *   (run.sh sets DURABLETS_HOST and runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";

const WORKDIR = process.env.MATRIX_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "matrix-"));
fs.mkdirSync(WORKDIR, { recursive: true });

const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-matrix.ts");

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

// ---------------------------------------------------------------- U. unit
// Fake `all` with the core combinator's contract (collect outcomes,
// or fail-fast bare values throwing the first failure and never
// running the siblings after it), recording every wave width.
const waves: { size: number; failFast: boolean }[] = [];
(globalThis as any).all = (thunks: (() => unknown)[], failFast?: boolean) => {
  waves.push({ size: thunks.length, failFast: !!failFast });
  if (failFast) {
    const values: unknown[] = [];
    for (const t of thunks) values.push(t());
    return values;
  }
  const outcomes: unknown[] = [];
  for (const t of thunks) {
    try {
      outcomes.push({ ok: true, value: t() });
    } catch (e) {
      const rec = (typeof e === "object" && e !== null ? e : {}) as { name?: unknown; message?: unknown };
      outcomes.push({
        ok: false,
        error:
          e instanceof Error
            ? { name: e.name, message: e.message }
            : typeof rec.message === "string"
              ? { name: rec.name, message: rec.message }
              : e,
      });
    }
  }
  return outcomes;
};
const { matrix } = await import("../src/agentts");

{
  waves.length = 0;
  const outcomes = matrix(
    { variant: ["a", "b"], prompt: ["x", "y"] },
    (cell) => {
      if (cell.variant === "b" && cell.prompt === "y") throw new Error("b/y exploded");
      return `${cell.variant}/${cell.prompt}`;
    },
    { maxParallel: 2 },
  );
  check(
    JSON.stringify(outcomes) ===
      JSON.stringify([
        { name: "variant=a, prompt=x", combo: { variant: "a", prompt: "x" }, ok: true, value: "a/x" },
        { name: "variant=a, prompt=y", combo: { variant: "a", prompt: "y" }, ok: true, value: "a/y" },
        { name: "variant=b, prompt=x", combo: { variant: "b", prompt: "x" }, ok: true, value: "b/x" },
        {
          name: "variant=b, prompt=y",
          combo: { variant: "b", prompt: "y" },
          ok: false,
          error: { name: "Error", message: "b/y exploded" },
        },
      ]) && JSON.stringify(waves) === JSON.stringify([{ size: 2, failFast: false }, { size: 2, failFast: false }]),
    `U OK: collect-all 2x2 in cell order (last axis fastest), waves of 2, failure is an outcome`,
  );
}
{
  waves.length = 0;
  const ran: string[] = [];
  let caught: any = null;
  try {
    matrix(
      { variant: ["bad", "sibling", "later1", "later2"] },
      (cell) => {
        ran.push(cell.variant);
        if (cell.variant === "bad") {
          const e = new Error("bad variant exploded");
          e.name = "JudgeError";
          throw e;
        }
        return cell.variant;
      },
      { maxParallel: 2, failFast: true },
    );
  } catch (e) {
    caught = e;
  }
  check(
    caught instanceof Error &&
      caught.name === "JudgeError" &&
      caught.message === "matrix cell variant=bad failed: bad variant exploded" &&
      JSON.stringify(ran) === JSON.stringify(["bad"]) &&
      JSON.stringify(waves) === JSON.stringify([{ size: 2, failFast: true }]),
    `U OK: fail-fast throws the first failure named with its error name; sibling + later wave never run (ran ${JSON.stringify(ran)})`,
  );
  waves.length = 0;
  const cells = matrix(
    { variant: ["a", "b"], prompt: ["x", "y", "z"] },
    (cell) => `${cell.variant}/${cell.prompt}`,
    { maxParallel: 3, failFast: true },
  );
  check(
    cells.length === 6 &&
      cells[0].name === "variant=a, prompt=x" &&
      cells[5].name === "variant=b, prompt=z" &&
      cells[5].value === "b/z" &&
      JSON.stringify(waves) === JSON.stringify([{ size: 3, failFast: true }, { size: 3, failFast: true }]),
    `U OK: fail-fast success returns bare cells in order, waves of 3`,
  );
}
{
  waves.length = 0;
  matrix({ variant: ["a", "b", "c"] }, (cell) => cell.variant);
  const absent = JSON.stringify(waves);
  waves.length = 0;
  matrix({ variant: ["a", "b", "c"] }, (cell) => cell.variant, { maxParallel: 99 });
  const over = JSON.stringify(waves);
  waves.length = 0;
  matrix({ variant: ["a", "b", "c"] }, (cell) => cell.variant, { maxParallel: 1 });
  check(
    absent === JSON.stringify([{ size: 3, failFast: false }]) &&
      over === absent &&
      JSON.stringify(waves) ===
        JSON.stringify([
          { size: 1, failFast: false },
          { size: 1, failFast: false },
          { size: 1, failFast: false },
        ]),
    `U OK: maxParallel absent / over-large is one wave; maxParallel 1 is waves of one`,
  );
}
{
  const undef = matrix({ variant: ["a"] }, () => undefined as never);
  let ffMsg = "";
  try {
    matrix({ variant: ["a"] }, () => undefined as never, { failFast: true });
  } catch (e) {
    ffMsg = e instanceof Error ? e.message : String(e);
  }
  const thrown = matrix({ variant: ["a"] }, () => {
    throw "plain string failure";
  });
  let cancel: any = null;
  try {
    matrix(
      { variant: ["a"] },
      () => {
        const e = new Error("run cancelled");
        e.name = "CancellationError";
        throw e;
      },
      { failFast: true },
    );
  } catch (e) {
    cancel = e;
  }
  check(
    undef.length === 1 &&
      !undef[0].ok &&
      JSON.stringify((undef[0] as any).error).includes("matrix cell variant=a result") &&
      ffMsg.includes("matrix cell variant=a failed:") &&
      ffMsg.includes("undefined") &&
      thrown.length === 1 &&
      !thrown[0].ok &&
      (thrown[0] as any).error === "plain string failure" &&
      cancel instanceof Error &&
      cancel.name === "CancellationError" &&
      cancel.message === "run cancelled",
    `U OK: undefined return is a named cell failure (collect + fail-fast), non-Error throw crosses as-is, CancellationError unwrapped`,
  );
}
{
  const outcomes = matrix({ cfg: [{ model: "a" }, { model: "b" }], n: [1, true, null] }, (cell) => {
    const seen = `${cell.cfg.model}/${String(cell.n)}`;
    cell.cfg.model = "hacked";
    return seen;
  });
  check(
    outcomes.length === 6 &&
      outcomes.every((o) => o.ok) &&
      (outcomes[0] as any).combo.cfg.model === "a" &&
      (outcomes[3] as any).combo.cfg.model === "b" &&
      outcomes[0].name === 'cfg={"model":"a"}, n=1' &&
      outcomes[1].name === 'cfg={"model":"a"}, n=true' &&
      outcomes[2].name === 'cfg={"model":"a"}, n=null',
    `U OK: combo mutation is isolated per cell; object/number/boolean/null axis values name deterministically`,
  );
  const hostileNames = matrix({ variant: ["a\nRUN fake", "b,c=d"] }, (cell) => cell.variant);
  check(
    hostileNames[0].name === 'variant="a\\nRUN fake"' &&
      !hostileNames[0].name.includes("\n") &&
      hostileNames[1].name === 'variant="b,c=d"',
    `U OK: hostile string values are JSON-quoted in cell names — no forged name or log line`,
  );
}
{
  let fnCalls = 0;
  const boom = () => {
    fnCalls++;
    return "ran";
  };
  const circular: any = { self: null };
  circular.self = circular;
  const many = Array.from({ length: 17 }, (_, i) => `v${i}`);
  const cases: [string, () => unknown][] = [
    ["axes null", () => matrix(null as never, boom)],
    ["axes array", () => matrix([] as never, boom)],
    ["axes empty", () => matrix({}, boom)],
    ["nine axes", () => matrix({ a: [1], b: [1], c: [1], d: [1], e: [1], f: [1], g: [1], h: [1], i: [1] }, boom)],
    ["bad axis name", () => matrix({ "bad name": ["a"] }, boom)],
    ["axis not array", () => matrix({ variant: "a" as never }, boom)],
    ["axis empty", () => matrix({ variant: [] as string[] }, boom)],
    ["axis 65 values", () => matrix({ variant: Array.from({ length: 65 }, (_, i) => `v${i}`) }, boom)],
    ["duplicate value", () => matrix({ variant: ["a", "a"] }, boom)],
    ["undefined value", () => matrix({ variant: [undefined] as never }, boom)],
    ["function value", () => matrix({ variant: [() => 1] as never }, boom)],
    ["NaN value", () => matrix({ variant: [NaN] }, boom)],
    ["Map value", () => matrix({ variant: [new Map()] as never }, boom)],
    ["circular value", () => matrix({ variant: [circular] }, boom)],
    ["cells over cap", () => matrix({ variant: many, prompt: many }, boom)],
    ["fn not function", () => matrix({ variant: ["a"] }, "nope" as never)],
    ["options null", () => matrix({ variant: ["a"] }, boom, null as never)],
    ["options array", () => matrix({ variant: ["a"] }, boom, [] as never)],
    ["unknown option", () => matrix({ variant: ["a"] }, boom, { failFastt: true } as never)],
    ["maxParallel 0", () => matrix({ variant: ["a"] }, boom, { maxParallel: 0 })],
    ["maxParallel -1", () => matrix({ variant: ["a"] }, boom, { maxParallel: -1 })],
    ["maxParallel 1.5", () => matrix({ variant: ["a"] }, boom, { maxParallel: 1.5 })],
    ["maxParallel NaN", () => matrix({ variant: ["a"] }, boom, { maxParallel: NaN })],
    ["maxParallel string", () => matrix({ variant: ["a"] }, boom, { maxParallel: "2" as never })],
    ["failFast string", () => matrix({ variant: ["a"] }, boom, { failFast: "yes" as never })],
  ];
  waves.length = 0;
  for (const [name, fn] of cases) {
    let msg = "";
    try {
      fn();
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    check(
      msg.startsWith("matrix refused:") && msg.includes("nothing dispatched"),
      `U OK: hostile ${name} refused named (${msg.slice(0, 110)})`,
    );
  }
  check(fnCalls === 0 && waves.length === 0, `U OK: no hostile case called fn or started a wave`);
}

// ---------------------------------------------------------------- e2e helpers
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
function counterLines(stateDir: string): string[] {
  const p = path.join(stateDir, "counter.txt");
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter((l) => l.length > 0);
}
function journalEvents(stateDir: string, runId: string): any[] {
  const p = path.join(stateDir, "journals", `${runId}.journal`);
  if (!fs.existsSync(p)) return [];
  return fs
    .readFileSync(p, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l));
}
function forksOf(stateDir: string, runId: string): any[] {
  return journalEvents(stateDir, runId).filter((e) => e.event === "fork");
}
/** Submit, drive, and read the result — three fresh CLI processes. */
function runMode(
  stateDir: string,
  runId: string,
  mode: string,
): { submitRc: number; driveRc: number; result: any; err: string } {
  const submit = cli([
    "run", WORKFLOW, "--run-id", runId, "--adapter", "direct",
    "--input", JSON.stringify({ counterFile: path.join(stateDir, "counter.txt"), mode }),
    "--state-dir", stateDir,
  ]);
  const drive = cli(["queue", "run", "--adapter", "direct", "--state-dir", stateDir]);
  const res = cli(["result", runId, "--state-dir", stateDir]);
  let result: any = null;
  try {
    result = JSON.parse(res.out);
  } catch {
    /* named by the checks below */
  }
  return {
    submitRc: submit.rc,
    driveRc: drive.rc,
    result,
    err: `${submit.err} ${drive.err} ${res.err}`.trim(),
  };
}

// ---------------------------------------------------------------- A. collect
{
  const sd = stateDirFor("a-collect");
  const r = runMode(sd, "matrix-a1", "collect");
  check(
    r.submitRc === 0 && r.driveRc === 0 &&
      JSON.stringify(r.result?.lines) ===
        JSON.stringify([
          "variant=a, prompt=x ok a/x",
          "variant=a, prompt=y ok a/y",
          "variant=b, prompt=x ok b/x",
          "variant=b, prompt=y FAILED variant b prompt y exploded",
        ]),
    `A OK: collect 2x2 cross-process — three outcomes survive the failed cell, in cell order (${r.err.slice(0, 200)})`,
  );
  const forks = forksOf(sd, "matrix-a1");
  check(
    JSON.stringify([...counterLines(sd).slice(0, 2)].sort()) === JSON.stringify(["a/x", "a/y"]) &&
      JSON.stringify([...counterLines(sd).slice(2)].sort()) === JSON.stringify(["b/x", "b/y"]) &&
      forks.length === 2 &&
      forks.every((f) => (f.childRuns ?? []).length === 2 && f.failFast === false),
    `A OK: each cell ran exactly once; journal forks are two waves of two, failFast false (forks ${JSON.stringify(forks.map((f) => (f.childRuns ?? []).length))})`,
  );
  const q = cli(["query", "matrix-a1", "--state-dir", sd]);
  let qj: any = null;
  try {
    qj = JSON.parse(q.out);
  } catch {
    /* named below */
  }
  check(qj?.status === "done", `A OK: fresh-process query reads the matrix run done`);
}

// ---------------------------------------------------------------- B. fail-fast values
{
  const sd = stateDirFor("b-values");
  const r = runMode(sd, "matrix-b1", "values");
  const forks = forksOf(sd, "matrix-b1");
  check(
    r.driveRc === 0 &&
      JSON.stringify(r.result?.lines) ===
        JSON.stringify([
          "variant=a, prompt=x = a/x",
          "variant=a, prompt=y = a/y",
          "variant=a, prompt=z = a/z",
          "variant=b, prompt=x = b/x",
          "variant=b, prompt=y = b/y",
          "variant=b, prompt=z = b/z",
        ]) &&
      forks.length === 2 &&
      forks.every((f) => (f.childRuns ?? []).length === 3 && f.failFast === true) &&
      counterLines(sd).length === 6,
    `B OK: fail-fast 2x3 at maxParallel 3 returns bare cells in order; two waves of three in the journal (${r.err.slice(0, 200)})`,
  );
}

// ---------------------------------------------------------------- C. fail-fast throw
{
  const sd = stateDirFor("c-failfast");
  const r = runMode(sd, "matrix-c1", "failfast");
  const forks = forksOf(sd, "matrix-c1");
  const joins = journalEvents(sd, "matrix-c1").filter((e) => e.event === "join");
  check(
    r.driveRc === 0 &&
      r.result?.caught === "matrix cell variant=bad failed: bad variant exploded" &&
      JSON.stringify(counterLines(sd)) === JSON.stringify(["bad"]),
    `C OK: fail-fast throw names the cell; only bad ran — sibling cancelled, later wave never started (${r.err.slice(0, 200)})`,
  );
  check(
    forks.length === 1 &&
      (forks[0].childRuns ?? []).length === 2 &&
      forks[0].failFast === true &&
      joins.length === 1 &&
      joins[0].failedBranch === 0 &&
      JSON.stringify(joins[0].cancelled) === JSON.stringify([1]),
    `C OK: one fork of two, join records failedBranch 0 + cancelled [1]; no second fork (forks ${forks.length})`,
  );
}

// ---------------------------------------------------------------- D. decide, maxParallel 1
{
  const sd = stateDirFor("d-decide");
  const r = runMode(sd, "matrix-d1", "decide");
  const forks = forksOf(sd, "matrix-d1");
  const lines: string[] = Array.isArray(r.result?.lines) ? r.result.lines : [];
  check(
    r.driveRc === 0 &&
      lines.length === 4 &&
      lines.every((l) => / ok (revise|keep)$/.test(l)) &&
      forks.length === 4 &&
      forks.every((f) => (f.childRuns ?? []).length === 1),
    `D OK: decide cells at maxParallel 1 — four waves of one branch, every outcome a declared option (${JSON.stringify(lines)})`,
  );
}

// ---------------------------------------------------------------- E. nested
{
  const sd = stateDirFor("e-nested");
  const r = runMode(sd, "matrix-e1", "nested");
  check(
    r.driveRc === 0 &&
      JSON.stringify(r.result?.lines) ===
        JSON.stringify(["variant=a ok a/x+a/y", "variant=b ok b/x+b/y"]) &&
      JSON.stringify(counterLines(sd)) === JSON.stringify(["a/x", "a/y", "b/x", "b/y"]),
    `E OK: nested matrix completes; all four leaf cells ran exactly once (${r.err.slice(0, 200)})`,
  );
}

// ---------------------------------------------------------------- F. hostile e2e
{
  const sd = stateDirFor("f-hostile");
  const r = runMode(sd, "matrix-f1", "hostile");
  const lines: string[] = Array.isArray(r.result?.lines) ? r.result.lines : [];
  check(
    r.driveRc === 0 &&
      lines.length === 6 &&
      lines.every((l) => l.startsWith("matrix refused:") && l.includes("nothing dispatched")) &&
      counterLines(sd).length === 0 &&
      forksOf(sd, "matrix-f1").length === 0,
    `F OK: hostile matrices refused named in-engine; counter untouched, zero forks (${JSON.stringify(lines).slice(0, 300)})`,
  );
}

// ---------------------------------------------------------------- G. mutate
{
  const sd = stateDirFor("g-mutate");
  const r = runMode(sd, "matrix-g1", "mutate");
  check(
    r.driveRc === 0 &&
      JSON.stringify(r.result?.lines) ===
        JSON.stringify([
          "variant=a combo=a value=a",
          "variant=b combo=b value=b",
        ]),
    `G OK: combo mutation inside fn cannot rewrite the returned cell (${r.err.slice(0, 200)})`,
  );
}

console.log(FAILURES.length ? `\n${FAILURES.length} FAILURES of ${checks} checks` : `\nPASS (${checks} checks)`);
process.exit(FAILURES.length ? 1 : 0);
