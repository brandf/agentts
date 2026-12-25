// average-precision trap test workflow (PM 2026-12-25j slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  averagePrecision,
  type AveragePrecisionResult,
  type AveragePrecisionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AveragePrecisionInput { mode: string; label: string }
export interface AveragePrecisionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AveragePrecisionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AveragePrecisionInput,
): AveragePrecisionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(averagePrecision({ name: "main", op: "configure", scores: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4], outcomes: [1, 0, 1, 1, 0, 0] })));
    lines.push(describe(averagePrecision({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(averagePrecision({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(averagePrecision({ name: "main", op: "configure", scores: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4], outcomes: [1, 0, 1, 1, 0, 0] })));
    lines.push(attempt("bad-op", () => averagePrecision({ name: "main", op: "peek" } as unknown as AveragePrecisionSpec)));
    lines.push(attempt("reconfigure", () => averagePrecision({ name: "main", op: "configure", scores: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4], outcomes: [1, 0, 1, 1, 0, 0] })));
    lines.push(attempt("query-before-configure", () => averagePrecision({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-scores", () => averagePrecision({ name: "other", op: "configure", scores: [0.9], outcomes: [1, 0, 1, 1, 0, 0] } as unknown as AveragePrecisionSpec)));
    lines.push(attempt("bad-outcomes", () => averagePrecision({ name: "other", op: "configure", scores: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4], outcomes: [1] } as unknown as AveragePrecisionSpec)));
    lines.push(attempt("bad-probe", () => averagePrecision({ name: "main", op: "query", probe: 0 } as unknown as AveragePrecisionSpec)));
    lines.push(attempt("scores-on-query", () => averagePrecision({ name: "main", op: "query", scores: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4], probe: 1 } as unknown as AveragePrecisionSpec)));
    lines.push(attempt("secret-name", () => averagePrecision({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => averagePrecision({ name: "main", op: "status", password: "x" } as unknown as AveragePrecisionSpec)));
    lines.push(attempt("unknown-field", () => averagePrecision({ name: "main", op: "status", retries: 3 } as unknown as AveragePrecisionSpec)));
    lines.push(`clean ${describe(averagePrecision({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(averagePrecision({ name: "main", op: "configure", scores: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4], outcomes: [1, 0, 1, 1, 0, 0] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AveragePrecisionSpec, AveragePrecisionResult>("averagePrecision", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AveragePrecisionSpec, AveragePrecisionResult>("averagePrecision", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-outcomes", () =>
      trap<AveragePrecisionSpec, AveragePrecisionResult>("averagePrecision", { name: "other", op: "configure", scores: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4], outcomes: [1] })));
    lines.push(`clean ${describe(averagePrecision({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(averagePrecision({ name: "main", op: "configure", scores: [0.9, 0.8, 0.7, 0.6, 0.5, 0.4], outcomes: [1, 0, 1, 1, 0, 0] })));
    const g = gate({ question: "finish average-precision?" });
    const status = averagePrecision({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
