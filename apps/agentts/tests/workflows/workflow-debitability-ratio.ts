// debitability-ratio trap test workflow (sequence 2026-12-25cl slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  debitabilityRatio,
  type DebitabilityRatioResult,
  type DebitabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DebitabilityRatioInput { mode: string; label: string }
export interface DebitabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DebitabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DebitabilityRatioInput,
): DebitabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(debitabilityRatio({ name: "main", op: "configure", debitabilityfigures: [720, 1000, 460] })));
    lines.push(describe(debitabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(debitabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(debitabilityRatio({ name: "main", op: "configure", debitabilityfigures: [720, 1000, 460] })));
    lines.push(attempt("bad-op", () => debitabilityRatio({ name: "main", op: "peek" } as unknown as DebitabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => debitabilityRatio({ name: "main", op: "configure", debitabilityfigures: [720, 1000, 460] })));
    lines.push(attempt("query-before-configure", () => debitabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-debitabilityfigures", () => debitabilityRatio({ name: "other", op: "configure", debitabilityfigures: [] } as unknown as DebitabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => debitabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DebitabilityRatioSpec)));
    lines.push(attempt("debitabilityfigures-on-query", () => debitabilityRatio({ name: "main", op: "query", debitabilityfigures: [720, 1000, 460], probe: 1 } as unknown as DebitabilityRatioSpec)));
    lines.push(attempt("secret-name", () => debitabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => debitabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DebitabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => debitabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DebitabilityRatioSpec)));
    lines.push(`clean ${describe(debitabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(debitabilityRatio({ name: "main", op: "configure", debitabilityfigures: [720, 1000, 460] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DebitabilityRatioSpec, DebitabilityRatioResult>("debitabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DebitabilityRatioSpec, DebitabilityRatioResult>("debitabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-debitabilityfigures", () =>
      trap<DebitabilityRatioSpec, DebitabilityRatioResult>("debitabilityRatio", { name: "other", op: "configure", debitabilityfigures: [] })));
    lines.push(`clean ${describe(debitabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(debitabilityRatio({ name: "main", op: "configure", debitabilityfigures: [720, 1000, 460] })));
    const g = gate({ question: "finish debitability-ratio?" });
    const status = debitabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
