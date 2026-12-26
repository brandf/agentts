// substitutability-ratio trap test workflow (sequence 2026-12-25be slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  substitutabilityRatio,
  type SubstitutabilityRatioResult,
  type SubstitutabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SubstitutabilityRatioInput { mode: string; label: string }
export interface SubstitutabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SubstitutabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SubstitutabilityRatioInput,
): SubstitutabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(substitutabilityRatio({ name: "main", op: "configure", substitutabilityfigures: [700, 1000, 510] })));
    lines.push(describe(substitutabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(substitutabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(substitutabilityRatio({ name: "main", op: "configure", substitutabilityfigures: [700, 1000, 510] })));
    lines.push(attempt("bad-op", () => substitutabilityRatio({ name: "main", op: "peek" } as unknown as SubstitutabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => substitutabilityRatio({ name: "main", op: "configure", substitutabilityfigures: [700, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => substitutabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-substitutabilityfigures", () => substitutabilityRatio({ name: "other", op: "configure", substitutabilityfigures: [] } as unknown as SubstitutabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => substitutabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SubstitutabilityRatioSpec)));
    lines.push(attempt("substitutabilityfigures-on-query", () => substitutabilityRatio({ name: "main", op: "query", substitutabilityfigures: [700, 1000, 510], probe: 1 } as unknown as SubstitutabilityRatioSpec)));
    lines.push(attempt("secret-name", () => substitutabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => substitutabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SubstitutabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => substitutabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SubstitutabilityRatioSpec)));
    lines.push(`clean ${describe(substitutabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(substitutabilityRatio({ name: "main", op: "configure", substitutabilityfigures: [700, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SubstitutabilityRatioSpec, SubstitutabilityRatioResult>("substitutabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SubstitutabilityRatioSpec, SubstitutabilityRatioResult>("substitutabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-substitutabilityfigures", () =>
      trap<SubstitutabilityRatioSpec, SubstitutabilityRatioResult>("substitutabilityRatio", { name: "other", op: "configure", substitutabilityfigures: [] })));
    lines.push(`clean ${describe(substitutabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(substitutabilityRatio({ name: "main", op: "configure", substitutabilityfigures: [700, 1000, 510] })));
    const g = gate({ question: "finish substitutability-ratio?" });
    const status = substitutabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
