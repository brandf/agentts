// falsifiability-ratio trap test workflow (sequence 2026-12-25co slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  falsifiabilityRatio,
  type FalsifiabilityRatioResult,
  type FalsifiabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FalsifiabilityRatioInput { mode: string; label: string }
export interface FalsifiabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FalsifiabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FalsifiabilityRatioInput,
): FalsifiabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(falsifiabilityRatio({ name: "main", op: "configure", falsifiabilityfigures: [640, 1000, 350] })));
    lines.push(describe(falsifiabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(falsifiabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(falsifiabilityRatio({ name: "main", op: "configure", falsifiabilityfigures: [640, 1000, 350] })));
    lines.push(attempt("bad-op", () => falsifiabilityRatio({ name: "main", op: "peek" } as unknown as FalsifiabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => falsifiabilityRatio({ name: "main", op: "configure", falsifiabilityfigures: [640, 1000, 350] })));
    lines.push(attempt("query-before-configure", () => falsifiabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-falsifiabilityfigures", () => falsifiabilityRatio({ name: "other", op: "configure", falsifiabilityfigures: [] } as unknown as FalsifiabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => falsifiabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FalsifiabilityRatioSpec)));
    lines.push(attempt("falsifiabilityfigures-on-query", () => falsifiabilityRatio({ name: "main", op: "query", falsifiabilityfigures: [640, 1000, 350], probe: 1 } as unknown as FalsifiabilityRatioSpec)));
    lines.push(attempt("secret-name", () => falsifiabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => falsifiabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FalsifiabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => falsifiabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FalsifiabilityRatioSpec)));
    lines.push(`clean ${describe(falsifiabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(falsifiabilityRatio({ name: "main", op: "configure", falsifiabilityfigures: [640, 1000, 350] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FalsifiabilityRatioSpec, FalsifiabilityRatioResult>("falsifiabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FalsifiabilityRatioSpec, FalsifiabilityRatioResult>("falsifiabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-falsifiabilityfigures", () =>
      trap<FalsifiabilityRatioSpec, FalsifiabilityRatioResult>("falsifiabilityRatio", { name: "other", op: "configure", falsifiabilityfigures: [] })));
    lines.push(`clean ${describe(falsifiabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(falsifiabilityRatio({ name: "main", op: "configure", falsifiabilityfigures: [640, 1000, 350] })));
    const g = gate({ question: "finish falsifiability-ratio?" });
    const status = falsifiabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
