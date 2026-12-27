// reinstatability-ratio trap test workflow (sequence 2026-12-25cj slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reinstatabilityRatio,
  type ReinstatabilityRatioResult,
  type ReinstatabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReinstatabilityRatioInput { mode: string; label: string }
export interface ReinstatabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReinstatabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReinstatabilityRatioInput,
): ReinstatabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reinstatabilityRatio({ name: "main", op: "configure", reinstatabilityfigures: [540, 1000, 230] })));
    lines.push(describe(reinstatabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reinstatabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reinstatabilityRatio({ name: "main", op: "configure", reinstatabilityfigures: [540, 1000, 230] })));
    lines.push(attempt("bad-op", () => reinstatabilityRatio({ name: "main", op: "peek" } as unknown as ReinstatabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => reinstatabilityRatio({ name: "main", op: "configure", reinstatabilityfigures: [540, 1000, 230] })));
    lines.push(attempt("query-before-configure", () => reinstatabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reinstatabilityfigures", () => reinstatabilityRatio({ name: "other", op: "configure", reinstatabilityfigures: [] } as unknown as ReinstatabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => reinstatabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ReinstatabilityRatioSpec)));
    lines.push(attempt("reinstatabilityfigures-on-query", () => reinstatabilityRatio({ name: "main", op: "query", reinstatabilityfigures: [540, 1000, 230], probe: 1 } as unknown as ReinstatabilityRatioSpec)));
    lines.push(attempt("secret-name", () => reinstatabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reinstatabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ReinstatabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => reinstatabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ReinstatabilityRatioSpec)));
    lines.push(`clean ${describe(reinstatabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reinstatabilityRatio({ name: "main", op: "configure", reinstatabilityfigures: [540, 1000, 230] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReinstatabilityRatioSpec, ReinstatabilityRatioResult>("reinstatabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReinstatabilityRatioSpec, ReinstatabilityRatioResult>("reinstatabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reinstatabilityfigures", () =>
      trap<ReinstatabilityRatioSpec, ReinstatabilityRatioResult>("reinstatabilityRatio", { name: "other", op: "configure", reinstatabilityfigures: [] })));
    lines.push(`clean ${describe(reinstatabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reinstatabilityRatio({ name: "main", op: "configure", reinstatabilityfigures: [540, 1000, 230] })));
    const g = gate({ question: "finish reinstatability-ratio?" });
    const status = reinstatabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
