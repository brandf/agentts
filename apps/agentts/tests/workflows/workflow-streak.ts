// Streak trap test workflow (PM
// 2026-12-23j slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  streak,
  type StreakResult,
  type StreakSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StreakInput { mode: string; label: string }
export interface StreakOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function fmt(v: number | null): string {
  return v === null ? "null" : v.toFixed(2);
}
function describe(r: StreakResult): string {
  return `${r.name}:${r.op}:${r.status}:outcome=${r.outcome}:current=${r.currentFailures}:best=${r.bestFailures}:total=${r.total}:successes=${r.successes}:failures=${r.failures}:threshold=${r.threshold}:alert=${r.alert}`;
}

export default function run(
  input: StreakInput,
): StreakOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(streak({ name: "job", op: "record", outcome: "failure" })));
    lines.push(describe(streak({ name: "job", op: "record", outcome: "failure" })));
    lines.push(describe(streak({ name: "job", op: "record", outcome: "success" })));
    lines.push(describe(streak({ name: "job", op: "record", outcome: "failure" })));
    lines.push(describe(streak({ name: "job", op: "record", outcome: "failure" })));
    lines.push(describe(streak({ name: "job", op: "record", outcome: "failure" })));
    lines.push(describe(streak({ name: "job", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(streak({ name: "job", op: "record", outcome: "failure" })));
    lines.push(attempt("bad-op", () => streak(
      { name: "job", op: "peek" } as unknown as StreakSpec)));
    lines.push(attempt("bad-outcome", () => streak(
      { name: "job", op: "record", outcome: "maybe" } as unknown as StreakSpec)));
    lines.push(attempt("bad-threshold", () => streak({ name: "job", op: "record", outcome: "failure", threshold: 0 })));
    lines.push(attempt("outcome-on-status", () => streak({ name: "job", op: "status", outcome: "failure" })));
    lines.push(attempt("secret-name", () => streak({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => streak(
      { name: "job", op: "status", password: "x" } as unknown as StreakSpec)));
    lines.push(attempt("unknown-field", () => streak(
      { name: "job", op: "status", retries: 3 } as unknown as StreakSpec)));
    lines.push(`clean ${describe(streak({ name: "job", op: "record", outcome: "failure" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(streak({ name: "job", op: "record", outcome: "failure" })));
    lines.push(attempt("direct-garbage", () =>
      trap<StreakSpec, StreakResult>("streak", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StreakSpec, StreakResult>("streak", { name: "job", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-outcome", () =>
      trap<StreakSpec, StreakResult>("streak", { name: "job", op: "record", outcome: "maybe" })));
    lines.push(`clean ${describe(streak({ name: "job", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(streak({ name: "job", op: "record", outcome: "failure" })));
    const g = gate({ question: "finish streak?" });
    lines.push(describe(streak({ name: "job", op: "record", outcome: "failure" })));
    const status = streak({ name: "job", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
