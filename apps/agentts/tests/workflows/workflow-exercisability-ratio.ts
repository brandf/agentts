// exercisability-ratio trap test workflow (sequence 2026-12-25ci slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  exercisabilityRatio,
  type ExercisabilityRatioResult,
  type ExercisabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExercisabilityRatioInput { mode: string; label: string }
export interface ExercisabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExercisabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExercisabilityRatioInput,
): ExercisabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(exercisabilityRatio({ name: "main", op: "configure", exercisabilityfigures: [810, 1000, 530] })));
    lines.push(describe(exercisabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(exercisabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(exercisabilityRatio({ name: "main", op: "configure", exercisabilityfigures: [810, 1000, 530] })));
    lines.push(attempt("bad-op", () => exercisabilityRatio({ name: "main", op: "peek" } as unknown as ExercisabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => exercisabilityRatio({ name: "main", op: "configure", exercisabilityfigures: [810, 1000, 530] })));
    lines.push(attempt("query-before-configure", () => exercisabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-exercisabilityfigures", () => exercisabilityRatio({ name: "other", op: "configure", exercisabilityfigures: [] } as unknown as ExercisabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => exercisabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ExercisabilityRatioSpec)));
    lines.push(attempt("exercisabilityfigures-on-query", () => exercisabilityRatio({ name: "main", op: "query", exercisabilityfigures: [810, 1000, 530], probe: 1 } as unknown as ExercisabilityRatioSpec)));
    lines.push(attempt("secret-name", () => exercisabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => exercisabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ExercisabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => exercisabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ExercisabilityRatioSpec)));
    lines.push(`clean ${describe(exercisabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(exercisabilityRatio({ name: "main", op: "configure", exercisabilityfigures: [810, 1000, 530] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExercisabilityRatioSpec, ExercisabilityRatioResult>("exercisabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExercisabilityRatioSpec, ExercisabilityRatioResult>("exercisabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-exercisabilityfigures", () =>
      trap<ExercisabilityRatioSpec, ExercisabilityRatioResult>("exercisabilityRatio", { name: "other", op: "configure", exercisabilityfigures: [] })));
    lines.push(`clean ${describe(exercisabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(exercisabilityRatio({ name: "main", op: "configure", exercisabilityfigures: [810, 1000, 530] })));
    const g = gate({ question: "finish exercisability-ratio?" });
    const status = exercisabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
