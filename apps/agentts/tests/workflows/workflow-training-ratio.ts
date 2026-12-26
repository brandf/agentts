// training-ratio trap test workflow (sequence 2026-12-25aw slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  trainingRatio,
  type TrainingRatioResult,
  type TrainingRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TrainingRatioInput { mode: string; label: string }
export interface TrainingRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TrainingRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TrainingRatioInput,
): TrainingRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(trainingRatio({ name: "main", op: "configure", trainingfigures: [640, 1000, 510] })));
    lines.push(describe(trainingRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(trainingRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(trainingRatio({ name: "main", op: "configure", trainingfigures: [640, 1000, 510] })));
    lines.push(attempt("bad-op", () => trainingRatio({ name: "main", op: "peek" } as unknown as TrainingRatioSpec)));
    lines.push(attempt("reconfigure", () => trainingRatio({ name: "main", op: "configure", trainingfigures: [640, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => trainingRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-trainingfigures", () => trainingRatio({ name: "other", op: "configure", trainingfigures: [] } as unknown as TrainingRatioSpec)));
    lines.push(attempt("bad-probe", () => trainingRatio({ name: "main", op: "query", probe: 0 } as unknown as TrainingRatioSpec)));
    lines.push(attempt("trainingfigures-on-query", () => trainingRatio({ name: "main", op: "query", trainingfigures: [640, 1000, 510], probe: 1 } as unknown as TrainingRatioSpec)));
    lines.push(attempt("secret-name", () => trainingRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => trainingRatio({ name: "main", op: "status", password: "x" } as unknown as TrainingRatioSpec)));
    lines.push(attempt("unknown-field", () => trainingRatio({ name: "main", op: "status", retries: 3 } as unknown as TrainingRatioSpec)));
    lines.push(`clean ${describe(trainingRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(trainingRatio({ name: "main", op: "configure", trainingfigures: [640, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TrainingRatioSpec, TrainingRatioResult>("trainingRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TrainingRatioSpec, TrainingRatioResult>("trainingRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-trainingfigures", () =>
      trap<TrainingRatioSpec, TrainingRatioResult>("trainingRatio", { name: "other", op: "configure", trainingfigures: [] })));
    lines.push(`clean ${describe(trainingRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(trainingRatio({ name: "main", op: "configure", trainingfigures: [640, 1000, 510] })));
    const g = gate({ question: "finish training-ratio?" });
    const status = trainingRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
