// benchmarkability-ratio trap test workflow (sequence 2026-12-25cp slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  benchmarkabilityRatio,
  type BenchmarkabilityRatioResult,
  type BenchmarkabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BenchmarkabilityRatioInput { mode: string; label: string }
export interface BenchmarkabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BenchmarkabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BenchmarkabilityRatioInput,
): BenchmarkabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(benchmarkabilityRatio({ name: "main", op: "configure", benchmarkabilityfigures: [810, 1000, 540] })));
    lines.push(describe(benchmarkabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(benchmarkabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(benchmarkabilityRatio({ name: "main", op: "configure", benchmarkabilityfigures: [810, 1000, 540] })));
    lines.push(attempt("bad-op", () => benchmarkabilityRatio({ name: "main", op: "peek" } as unknown as BenchmarkabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => benchmarkabilityRatio({ name: "main", op: "configure", benchmarkabilityfigures: [810, 1000, 540] })));
    lines.push(attempt("query-before-configure", () => benchmarkabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-benchmarkabilityfigures", () => benchmarkabilityRatio({ name: "other", op: "configure", benchmarkabilityfigures: [] } as unknown as BenchmarkabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => benchmarkabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BenchmarkabilityRatioSpec)));
    lines.push(attempt("benchmarkabilityfigures-on-query", () => benchmarkabilityRatio({ name: "main", op: "query", benchmarkabilityfigures: [810, 1000, 540], probe: 1 } as unknown as BenchmarkabilityRatioSpec)));
    lines.push(attempt("secret-name", () => benchmarkabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => benchmarkabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BenchmarkabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => benchmarkabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BenchmarkabilityRatioSpec)));
    lines.push(`clean ${describe(benchmarkabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(benchmarkabilityRatio({ name: "main", op: "configure", benchmarkabilityfigures: [810, 1000, 540] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BenchmarkabilityRatioSpec, BenchmarkabilityRatioResult>("benchmarkabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BenchmarkabilityRatioSpec, BenchmarkabilityRatioResult>("benchmarkabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-benchmarkabilityfigures", () =>
      trap<BenchmarkabilityRatioSpec, BenchmarkabilityRatioResult>("benchmarkabilityRatio", { name: "other", op: "configure", benchmarkabilityfigures: [] })));
    lines.push(`clean ${describe(benchmarkabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(benchmarkabilityRatio({ name: "main", op: "configure", benchmarkabilityfigures: [810, 1000, 540] })));
    const g = gate({ question: "finish benchmarkability-ratio?" });
    const status = benchmarkabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
