// Matrix fanout test workflow (backlog slice 10).
//
// Modes (input.mode):
//   collect  — variant x prompt (2x2), maxParallel 2, collect-all:
//              one cell throws after its exec; the other three
//              outcomes survive, in cell order.
//   values   — variant x prompt (2x3), maxParallel 3, failFast:
//              bare cells in cell order, two waves of three.
//   failfast — [bad, sibling, later1, later2], maxParallel 2,
//              failFast: bad throws, sibling is cancelled in its
//              wave, the later wave never starts; the workflow
//              catches the named throw and returns it.
//   decide   — variant x prompt decide traps, maxParallel 1:
//              four waves of one branch each.
//   nested   — a matrix inside a matrix cell.
//   hostile  — invalid matrix calls refused named in-engine,
//              before any trap: the cell function would exec-append
//              HOSTILE-RAN if it ever ran.
//   mutate   — the cell function mutates its combo copy; the
//              returned name/combo stay the declared cell.
//
// Every exec appends its cell label to input.counterFile, so
// "this cell ran / never ran" is provable from outside the journal.
import { exec, decide, matrix } from "../../src/agentts";

export interface MatrixInput {
  counterFile: string;
  mode: string;
}

export interface MatrixResult {
  lines: string[];
  caught: string;
}

export interface MatrixDecision {
  choice: string;
  confidence: number;
}

const APPEND =
  'printf "%s\\n" "$2" >> "$1"; printf %s "$2"';

function appendExec(counterFile: string, label: string): string {
  const r = exec({ cmd: "sh", args: ["-c", APPEND, "sh", counterFile, label] });
  if (r.exitCode !== 0) throw new Error(`append exec failed for ${label}: exit ${r.exitCode}`);
  return r.stdout.trim();
}

function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const m = (error as { message?: unknown }).message;
    if (typeof m === "string") return m;
  }
  return JSON.stringify(error) ?? String(error);
}

export default function run(input: MatrixInput): MatrixResult {
  const lines: string[] = [];
  let caught = "";

  if (input.mode === "collect") {
    const outcomes = matrix(
      { variant: ["a", "b"], prompt: ["x", "y"] },
      (cell) => {
        const label = `${cell.variant}/${cell.prompt}`;
        const value = appendExec(input.counterFile, label);
        if (cell.variant === "b" && cell.prompt === "y") {
          throw new Error("variant b prompt y exploded");
        }
        return value;
      },
      { maxParallel: 2 },
    );
    for (const o of outcomes) {
      lines.push(o.ok ? `${o.name} ok ${o.value}` : `${o.name} FAILED ${errorMessage(o.error)}`);
    }
  } else if (input.mode === "values") {
    const cells = matrix(
      { variant: ["a", "b"], prompt: ["x", "y", "z"] },
      (cell) => appendExec(input.counterFile, `${cell.variant}/${cell.prompt}`),
      { maxParallel: 3, failFast: true },
    );
    for (const c of cells) lines.push(`${c.name} = ${c.value}`);
  } else if (input.mode === "failfast") {
    try {
      matrix(
        { variant: ["bad", "sibling", "later1", "later2"] },
        (cell) => {
          const value = appendExec(input.counterFile, cell.variant);
          if (cell.variant === "bad") throw new Error("bad variant exploded");
          return value;
        },
        { maxParallel: 2, failFast: true },
      );
      lines.push("UNREACHABLE: failFast matrix returned");
    } catch (e) {
      caught = e instanceof Error ? e.message : String(e);
    }
  } else if (input.mode === "decide") {
    const outcomes = matrix(
      { variant: ["terse", "full"], prompt: ["revise", "keep"] },
      (cell) =>
        decide<MatrixDecision>({
          question: `variant ${cell.variant} prompt ${cell.prompt}: revise or keep the draft?`,
          options: ["revise", "keep"],
        }).choice,
      { maxParallel: 1 },
    );
    for (const o of outcomes) {
      lines.push(o.ok ? `${o.name} ok ${o.value}` : `${o.name} FAILED ${errorMessage(o.error)}`);
    }
  } else if (input.mode === "nested") {
    const outcomes = matrix(
      { variant: ["a", "b"] },
      (outer) => {
        const inner = matrix(
          { prompt: ["x", "y"] },
          (cell) => appendExec(input.counterFile, `${outer.variant}/${cell.prompt}`),
          { maxParallel: 2, failFast: true },
        );
        const values: string[] = [];
        for (const c of inner) values.push(c.value);
        return values.join("+");
      },
      { maxParallel: 1 },
    );
    for (const o of outcomes) {
      lines.push(o.ok ? `${o.name} ok ${o.value}` : `${o.name} FAILED ${errorMessage(o.error)}`);
    }
  } else if (input.mode === "hostile") {
    const boom = (): string => appendExec(input.counterFile, "HOSTILE-RAN");
    const many: string[] = [];
    for (let i = 0; i < 17; i++) many.push(`v${i}`);
    const cases: (() => unknown)[] = [
      () => matrix({ variant: ["a", "a"] }, boom),
      () => matrix({ variant: [] as string[] }, boom),
      () => matrix({ "bad name": ["a"] }, boom),
      () => matrix({ variant: ["a"] }, boom, { maxParallel: 0 }),
      () => matrix({ variant: ["a"] }, boom, { failFastt: true } as never),
      () => matrix({ variant: many, prompt: many }, boom),
    ];
    for (const c of cases) {
      try {
        c();
        lines.push("UNREACHABLE: hostile matrix returned");
      } catch (e) {
        lines.push(e instanceof Error ? e.message : String(e));
      }
    }
  } else if (input.mode === "mutate") {
    const outcomes = matrix({ variant: ["a", "b"] }, (cell) => {
      const seen = cell.variant;
      cell.variant = "hacked";
      return seen;
    });
    for (const o of outcomes) {
      lines.push(
        o.ok
          ? `${o.name} combo=${o.combo.variant} value=${o.value}`
          : `${o.name} FAILED ${errorMessage(o.error)}`,
      );
    }
  } else {
    throw new Error(`unknown matrix test mode ${JSON.stringify(input.mode)}`);
  }

  return { lines, caught };
}
