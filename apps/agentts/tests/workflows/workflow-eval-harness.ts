// Eval harness trap test workflow (PM 2026-12-23b slice 3).
import { evalHarness, exec, type EvalResult, type EvalSpec } from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EvalInput {
  mode: string;
  counterFile: string;
  label: string;
}
export interface EvalOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    fn();
    return `${label} UNEXPECTED-OK`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

export default function run(input: EvalInput): EvalOut {
  const lines: string[] = [];
  if (input.mode === "pass" || input.mode === "mock") {
    const r = evalHarness({
      name: "answer-quality",
      output: { answer: "the mitochondria is the powerhouse", confidence: 0.9 },
      rubric: [
        { criterion: "mentions-mitochondria", weight: 2, check: { kind: "contains", value: "mitochondria" } },
        { criterion: "has-confidence", check: { kind: "jsonField", field: "confidence" } },
        { criterion: "no-hedging", check: { kind: "notContains", value: "maybe" } },
      ],
      threshold: 0.75,
    });
    return { value: `pass:${r.score}:${r.passed}:${r.overridden}:${r.scores.map((s) => s.criterion + "=" + s.score).join(",")}`, lines };
  }
  if (input.mode === "park") {
    const r = evalHarness({
      name: "answer-quality",
      output: "short",
      rubric: [
        { criterion: "mentions-mitochondria", check: { kind: "contains", value: "mitochondria" } },
        { criterion: "long-enough", check: { kind: "minLength", min: 20 } },
      ],
      threshold: 0.5,
    });
    return { value: `park:${r.score}:${r.passed}:${r.overridden}`, lines };
  }
  if (input.mode === "throw") {
    lines.push(attempt("throw", () => evalHarness({
      name: "strict",
      output: "nope",
      rubric: [{ criterion: "contains-yes", check: { kind: "contains", value: "yes" } }],
      threshold: 1,
      onFail: "throw",
    })));
    return { value: "throw-caught", lines };
  }
  if (input.mode === "kill") {
    const r = evalHarness({
      name: "answer-quality",
      output: "short",
      rubric: [{ criterion: "long-enough", check: { kind: "minLength", min: 20 } }],
      threshold: 0.5,
    });
    const slow = exec({ cmd: "sh", args: ["-c", 'sleep 8; printf "x\\n" >> "$1"; printf slow-done', "sh", input.counterFile] });
    return { value: `kill:${r.score}:${r.overridden}:${slow.stdout}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("empty-rubric", () => evalHarness({
      name: "x", output: "a", rubric: [], threshold: 0.5 })));
    lines.push(attempt("bad-threshold", () => evalHarness({
      name: "x", output: "a", threshold: 2,
      rubric: [{ criterion: "c", check: { kind: "contains", value: "a" } }] })));
    lines.push(attempt("bad-regex", () => evalHarness({
      name: "x", output: "a", threshold: 0.5,
      rubric: [{ criterion: "c", check: { kind: "regex", pattern: "([" } }] })));
    lines.push(attempt("dup-criterion", () => evalHarness({
      name: "x", output: "a", threshold: 0.5,
      rubric: [
        { criterion: "c", check: { kind: "contains", value: "a" } },
        { criterion: "c", check: { kind: "contains", value: "b" } },
      ] })));
    lines.push(attempt("secret-output", () => evalHarness({
      name: "x", output: { apiKey: "v" }, threshold: 0.5,
      rubric: [{ criterion: "c", check: { kind: "contains", value: "a" } }] })));
    lines.push(attempt("direct-unknown-kind", () =>
      trap<EvalSpec, EvalResult>("evalHarness", {
        name: "x", output: "a", threshold: 0.5,
        rubric: [{ criterion: "c", check: { kind: "vibes" } }],
      })));
    const r = evalHarness({
      name: "clean", output: "yes indeed", threshold: 0.5,
      rubric: [{ criterion: "contains-yes", check: { kind: "contains", value: "yes" } }],
    });
    lines.push(`clean ${r.score} ${r.passed}`);
    return { value: "hostile-done", lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
