// compilability-ratio trap test workflow (sequence 2026-12-25bv slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  compilabilityRatio,
  type CompilabilityRatioResult,
  type CompilabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CompilabilityRatioInput { mode: string; label: string }
export interface CompilabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CompilabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CompilabilityRatioInput,
): CompilabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(compilabilityRatio({ name: "main", op: "configure", compilabilityfigures: [690, 1000, 380] })));
    lines.push(describe(compilabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(compilabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(compilabilityRatio({ name: "main", op: "configure", compilabilityfigures: [690, 1000, 380] })));
    lines.push(attempt("bad-op", () => compilabilityRatio({ name: "main", op: "peek" } as unknown as CompilabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => compilabilityRatio({ name: "main", op: "configure", compilabilityfigures: [690, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => compilabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-compilabilityfigures", () => compilabilityRatio({ name: "other", op: "configure", compilabilityfigures: [] } as unknown as CompilabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => compilabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CompilabilityRatioSpec)));
    lines.push(attempt("compilabilityfigures-on-query", () => compilabilityRatio({ name: "main", op: "query", compilabilityfigures: [690, 1000, 380], probe: 1 } as unknown as CompilabilityRatioSpec)));
    lines.push(attempt("secret-name", () => compilabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => compilabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CompilabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => compilabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CompilabilityRatioSpec)));
    lines.push(`clean ${describe(compilabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(compilabilityRatio({ name: "main", op: "configure", compilabilityfigures: [690, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CompilabilityRatioSpec, CompilabilityRatioResult>("compilabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CompilabilityRatioSpec, CompilabilityRatioResult>("compilabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-compilabilityfigures", () =>
      trap<CompilabilityRatioSpec, CompilabilityRatioResult>("compilabilityRatio", { name: "other", op: "configure", compilabilityfigures: [] })));
    lines.push(`clean ${describe(compilabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(compilabilityRatio({ name: "main", op: "configure", compilabilityfigures: [690, 1000, 380] })));
    const g = gate({ question: "finish compilability-ratio?" });
    const status = compilabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
