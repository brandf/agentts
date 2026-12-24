// interval-scheduling trap test workflow (PM
// 2026-12-23p slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  intervalScheduling,
  type IntervalSchedulingResult,
  type IntervalSchedulingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface IntervalSchedulingInput { mode: string; label: string }
export interface IntervalSchedulingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: IntervalSchedulingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:intervals=${r.intervals.join(";") || "-"}:selected=${r.selected.join(";") || "-"}`;
}

export default function run(
  input: IntervalSchedulingInput,
): IntervalSchedulingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(intervalScheduling({ name: "plan", op: "add-interval", task: "ann", start: 0, end: 3 })));
    lines.push(describe(intervalScheduling({ name: "plan", op: "add-interval", task: "bob", start: 2, end: 5 })));
    lines.push(describe(intervalScheduling({ name: "plan", op: "add-interval", task: "cid", start: 3, end: 6 })));
    lines.push(describe(intervalScheduling({ name: "plan", op: "add-interval", task: "dan", start: 5, end: 7 })));
    lines.push(describe(intervalScheduling({ name: "plan", op: "add-interval", task: "eve", start: 6, end: 9 })));
    lines.push(describe(intervalScheduling({ name: "plan", op: "select" })));
    lines.push(describe(intervalScheduling({ name: "plan", op: "status", task: "cid" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(intervalScheduling({ name: "plan", op: "add-interval", task: "ann", start: 0, end: 3 })));
    lines.push(attempt("bad-op", () => intervalScheduling({ name: "plan", op: "peek" } as unknown as IntervalSchedulingSpec)));
    lines.push(attempt("duplicate-task", () => intervalScheduling({ name: "plan", op: "add-interval", task: "ann", start: 4, end: 6 })));
    lines.push(attempt("inverted", () => intervalScheduling({ name: "plan", op: "add-interval", task: "bob", start: 5, end: 2 })));
    lines.push(attempt("equal-bounds", () => intervalScheduling({ name: "plan", op: "add-interval", task: "cid", start: 3, end: 3 })));
    lines.push(attempt("select-empty", () => intervalScheduling({ name: "emptyplan", op: "select" })));
    lines.push(attempt("unknown-task", () => intervalScheduling({ name: "plan", op: "status", task: "ghost" })));
    lines.push(attempt("task-on-select", () => intervalScheduling({ name: "plan", op: "select", task: "ann" })));
    lines.push(attempt("secret-name", () => intervalScheduling({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => intervalScheduling({ name: "plan", op: "status", password: "x" } as unknown as IntervalSchedulingSpec)));
    lines.push(attempt("unknown-field", () => intervalScheduling({ name: "plan", op: "status", retries: 3 } as unknown as IntervalSchedulingSpec)));
    lines.push(`clean ${describe(intervalScheduling({ name: "plan", op: "select" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(intervalScheduling({ name: "plan", op: "add-interval", task: "ann", start: 0, end: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<IntervalSchedulingSpec, IntervalSchedulingResult>("intervalScheduling", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<IntervalSchedulingSpec, IntervalSchedulingResult>("intervalScheduling", { name: "plan", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-start-garbage", () =>
      trap<IntervalSchedulingSpec, IntervalSchedulingResult>("intervalScheduling", { name: "plan", op: "add-interval", task: "bob", start: "x", end: 5 })));
    lines.push(`clean ${describe(intervalScheduling({ name: "plan", op: "status", task: "ann" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(intervalScheduling({ name: "plan", op: "add-interval", task: "ann", start: 0, end: 3 })));
    const g = gate({ question: "finish interval-scheduling?" });
    lines.push(describe(intervalScheduling({ name: "plan", op: "add-interval", task: "cid", start: 3, end: 6 })));
    const status = intervalScheduling({ name: "plan", op: "select" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
