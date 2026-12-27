// decodability-ratio trap test workflow (sequence 2026-12-25bt slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  decodabilityRatio,
  type DecodabilityRatioResult,
  type DecodabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DecodabilityRatioInput { mode: string; label: string }
export interface DecodabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DecodabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DecodabilityRatioInput,
): DecodabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(decodabilityRatio({ name: "main", op: "configure", decodabilityfigures: [820, 1000, 500] })));
    lines.push(describe(decodabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(decodabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(decodabilityRatio({ name: "main", op: "configure", decodabilityfigures: [820, 1000, 500] })));
    lines.push(attempt("bad-op", () => decodabilityRatio({ name: "main", op: "peek" } as unknown as DecodabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => decodabilityRatio({ name: "main", op: "configure", decodabilityfigures: [820, 1000, 500] })));
    lines.push(attempt("query-before-configure", () => decodabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-decodabilityfigures", () => decodabilityRatio({ name: "other", op: "configure", decodabilityfigures: [] } as unknown as DecodabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => decodabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DecodabilityRatioSpec)));
    lines.push(attempt("decodabilityfigures-on-query", () => decodabilityRatio({ name: "main", op: "query", decodabilityfigures: [820, 1000, 500], probe: 1 } as unknown as DecodabilityRatioSpec)));
    lines.push(attempt("secret-name", () => decodabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => decodabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DecodabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => decodabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DecodabilityRatioSpec)));
    lines.push(`clean ${describe(decodabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(decodabilityRatio({ name: "main", op: "configure", decodabilityfigures: [820, 1000, 500] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DecodabilityRatioSpec, DecodabilityRatioResult>("decodabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DecodabilityRatioSpec, DecodabilityRatioResult>("decodabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-decodabilityfigures", () =>
      trap<DecodabilityRatioSpec, DecodabilityRatioResult>("decodabilityRatio", { name: "other", op: "configure", decodabilityfigures: [] })));
    lines.push(`clean ${describe(decodabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(decodabilityRatio({ name: "main", op: "configure", decodabilityfigures: [820, 1000, 500] })));
    const g = gate({ question: "finish decodability-ratio?" });
    const status = decodabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
