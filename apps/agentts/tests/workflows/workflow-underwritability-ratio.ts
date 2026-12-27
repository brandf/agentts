// underwritability-ratio trap test workflow (sequence 2026-12-25cf slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  underwritabilityRatio,
  type UnderwritabilityRatioResult,
  type UnderwritabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UnderwritabilityRatioInput { mode: string; label: string }
export interface UnderwritabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UnderwritabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: UnderwritabilityRatioInput,
): UnderwritabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(underwritabilityRatio({ name: "main", op: "configure", underwritabilityfigures: [660, 1000, 330] })));
    lines.push(describe(underwritabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(underwritabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(underwritabilityRatio({ name: "main", op: "configure", underwritabilityfigures: [660, 1000, 330] })));
    lines.push(attempt("bad-op", () => underwritabilityRatio({ name: "main", op: "peek" } as unknown as UnderwritabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => underwritabilityRatio({ name: "main", op: "configure", underwritabilityfigures: [660, 1000, 330] })));
    lines.push(attempt("query-before-configure", () => underwritabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-underwritabilityfigures", () => underwritabilityRatio({ name: "other", op: "configure", underwritabilityfigures: [] } as unknown as UnderwritabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => underwritabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as UnderwritabilityRatioSpec)));
    lines.push(attempt("underwritabilityfigures-on-query", () => underwritabilityRatio({ name: "main", op: "query", underwritabilityfigures: [660, 1000, 330], probe: 1 } as unknown as UnderwritabilityRatioSpec)));
    lines.push(attempt("secret-name", () => underwritabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => underwritabilityRatio({ name: "main", op: "status", password: "x" } as unknown as UnderwritabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => underwritabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as UnderwritabilityRatioSpec)));
    lines.push(`clean ${describe(underwritabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(underwritabilityRatio({ name: "main", op: "configure", underwritabilityfigures: [660, 1000, 330] })));
    lines.push(attempt("direct-garbage", () =>
      trap<UnderwritabilityRatioSpec, UnderwritabilityRatioResult>("underwritabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UnderwritabilityRatioSpec, UnderwritabilityRatioResult>("underwritabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-underwritabilityfigures", () =>
      trap<UnderwritabilityRatioSpec, UnderwritabilityRatioResult>("underwritabilityRatio", { name: "other", op: "configure", underwritabilityfigures: [] })));
    lines.push(`clean ${describe(underwritabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(underwritabilityRatio({ name: "main", op: "configure", underwritabilityfigures: [660, 1000, 330] })));
    const g = gate({ question: "finish underwritability-ratio?" });
    const status = underwritabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
