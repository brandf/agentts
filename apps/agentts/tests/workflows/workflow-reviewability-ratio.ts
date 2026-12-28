// reviewability-ratio trap test workflow (sequence 2026-12-25cp slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reviewabilityRatio,
  type ReviewabilityRatioResult,
  type ReviewabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReviewabilityRatioInput { mode: string; label: string }
export interface ReviewabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReviewabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReviewabilityRatioInput,
): ReviewabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reviewabilityRatio({ name: "main", op: "configure", reviewabilityfigures: [840, 1000, 560] })));
    lines.push(describe(reviewabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reviewabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reviewabilityRatio({ name: "main", op: "configure", reviewabilityfigures: [840, 1000, 560] })));
    lines.push(attempt("bad-op", () => reviewabilityRatio({ name: "main", op: "peek" } as unknown as ReviewabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => reviewabilityRatio({ name: "main", op: "configure", reviewabilityfigures: [840, 1000, 560] })));
    lines.push(attempt("query-before-configure", () => reviewabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reviewabilityfigures", () => reviewabilityRatio({ name: "other", op: "configure", reviewabilityfigures: [] } as unknown as ReviewabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => reviewabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ReviewabilityRatioSpec)));
    lines.push(attempt("reviewabilityfigures-on-query", () => reviewabilityRatio({ name: "main", op: "query", reviewabilityfigures: [840, 1000, 560], probe: 1 } as unknown as ReviewabilityRatioSpec)));
    lines.push(attempt("secret-name", () => reviewabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reviewabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ReviewabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => reviewabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ReviewabilityRatioSpec)));
    lines.push(`clean ${describe(reviewabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reviewabilityRatio({ name: "main", op: "configure", reviewabilityfigures: [840, 1000, 560] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReviewabilityRatioSpec, ReviewabilityRatioResult>("reviewabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReviewabilityRatioSpec, ReviewabilityRatioResult>("reviewabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reviewabilityfigures", () =>
      trap<ReviewabilityRatioSpec, ReviewabilityRatioResult>("reviewabilityRatio", { name: "other", op: "configure", reviewabilityfigures: [] })));
    lines.push(`clean ${describe(reviewabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reviewabilityRatio({ name: "main", op: "configure", reviewabilityfigures: [840, 1000, 560] })));
    const g = gate({ question: "finish reviewability-ratio?" });
    const status = reviewabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
