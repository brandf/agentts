// transpilability-ratio trap test workflow (sequence 2026-12-25bw slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  transpilabilityRatio,
  type TranspilabilityRatioResult,
  type TranspilabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TranspilabilityRatioInput { mode: string; label: string }
export interface TranspilabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TranspilabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TranspilabilityRatioInput,
): TranspilabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(transpilabilityRatio({ name: "main", op: "configure", transpilabilityfigures: [760, 1000, 430] })));
    lines.push(describe(transpilabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(transpilabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(transpilabilityRatio({ name: "main", op: "configure", transpilabilityfigures: [760, 1000, 430] })));
    lines.push(attempt("bad-op", () => transpilabilityRatio({ name: "main", op: "peek" } as unknown as TranspilabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => transpilabilityRatio({ name: "main", op: "configure", transpilabilityfigures: [760, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => transpilabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-transpilabilityfigures", () => transpilabilityRatio({ name: "other", op: "configure", transpilabilityfigures: [] } as unknown as TranspilabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => transpilabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as TranspilabilityRatioSpec)));
    lines.push(attempt("transpilabilityfigures-on-query", () => transpilabilityRatio({ name: "main", op: "query", transpilabilityfigures: [760, 1000, 430], probe: 1 } as unknown as TranspilabilityRatioSpec)));
    lines.push(attempt("secret-name", () => transpilabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => transpilabilityRatio({ name: "main", op: "status", password: "x" } as unknown as TranspilabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => transpilabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as TranspilabilityRatioSpec)));
    lines.push(`clean ${describe(transpilabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(transpilabilityRatio({ name: "main", op: "configure", transpilabilityfigures: [760, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TranspilabilityRatioSpec, TranspilabilityRatioResult>("transpilabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TranspilabilityRatioSpec, TranspilabilityRatioResult>("transpilabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-transpilabilityfigures", () =>
      trap<TranspilabilityRatioSpec, TranspilabilityRatioResult>("transpilabilityRatio", { name: "other", op: "configure", transpilabilityfigures: [] })));
    lines.push(`clean ${describe(transpilabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(transpilabilityRatio({ name: "main", op: "configure", transpilabilityfigures: [760, 1000, 430] })));
    const g = gate({ question: "finish transpilability-ratio?" });
    const status = transpilabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
