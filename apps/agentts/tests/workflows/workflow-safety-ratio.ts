// safety-ratio trap test workflow (sequence 2026-12-25av slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  safetyRatio,
  type SafetyRatioResult,
  type SafetyRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SafetyRatioInput { mode: string; label: string }
export interface SafetyRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SafetyRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SafetyRatioInput,
): SafetyRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(safetyRatio({ name: "main", op: "configure", safetyfigures: [610, 1000, 470] })));
    lines.push(describe(safetyRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(safetyRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(safetyRatio({ name: "main", op: "configure", safetyfigures: [610, 1000, 470] })));
    lines.push(attempt("bad-op", () => safetyRatio({ name: "main", op: "peek" } as unknown as SafetyRatioSpec)));
    lines.push(attempt("reconfigure", () => safetyRatio({ name: "main", op: "configure", safetyfigures: [610, 1000, 470] })));
    lines.push(attempt("query-before-configure", () => safetyRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-safetyfigures", () => safetyRatio({ name: "other", op: "configure", safetyfigures: [] } as unknown as SafetyRatioSpec)));
    lines.push(attempt("bad-probe", () => safetyRatio({ name: "main", op: "query", probe: 0 } as unknown as SafetyRatioSpec)));
    lines.push(attempt("safetyfigures-on-query", () => safetyRatio({ name: "main", op: "query", safetyfigures: [610, 1000, 470], probe: 1 } as unknown as SafetyRatioSpec)));
    lines.push(attempt("secret-name", () => safetyRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => safetyRatio({ name: "main", op: "status", password: "x" } as unknown as SafetyRatioSpec)));
    lines.push(attempt("unknown-field", () => safetyRatio({ name: "main", op: "status", retries: 3 } as unknown as SafetyRatioSpec)));
    lines.push(`clean ${describe(safetyRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(safetyRatio({ name: "main", op: "configure", safetyfigures: [610, 1000, 470] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SafetyRatioSpec, SafetyRatioResult>("safetyRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SafetyRatioSpec, SafetyRatioResult>("safetyRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-safetyfigures", () =>
      trap<SafetyRatioSpec, SafetyRatioResult>("safetyRatio", { name: "other", op: "configure", safetyfigures: [] })));
    lines.push(`clean ${describe(safetyRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(safetyRatio({ name: "main", op: "configure", safetyfigures: [610, 1000, 470] })));
    const g = gate({ question: "finish safety-ratio?" });
    const status = safetyRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
