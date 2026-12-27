// mortgageability-ratio trap test workflow (sequence 2026-12-25ce slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  mortgageabilityRatio,
  type MortgageabilityRatioResult,
  type MortgageabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MortgageabilityRatioInput { mode: string; label: string }
export interface MortgageabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MortgageabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MortgageabilityRatioInput,
): MortgageabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(mortgageabilityRatio({ name: "main", op: "configure", mortgageabilityfigures: [770, 1000, 460] })));
    lines.push(describe(mortgageabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(mortgageabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(mortgageabilityRatio({ name: "main", op: "configure", mortgageabilityfigures: [770, 1000, 460] })));
    lines.push(attempt("bad-op", () => mortgageabilityRatio({ name: "main", op: "peek" } as unknown as MortgageabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => mortgageabilityRatio({ name: "main", op: "configure", mortgageabilityfigures: [770, 1000, 460] })));
    lines.push(attempt("query-before-configure", () => mortgageabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-mortgageabilityfigures", () => mortgageabilityRatio({ name: "other", op: "configure", mortgageabilityfigures: [] } as unknown as MortgageabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => mortgageabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MortgageabilityRatioSpec)));
    lines.push(attempt("mortgageabilityfigures-on-query", () => mortgageabilityRatio({ name: "main", op: "query", mortgageabilityfigures: [770, 1000, 460], probe: 1 } as unknown as MortgageabilityRatioSpec)));
    lines.push(attempt("secret-name", () => mortgageabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => mortgageabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MortgageabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => mortgageabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MortgageabilityRatioSpec)));
    lines.push(`clean ${describe(mortgageabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(mortgageabilityRatio({ name: "main", op: "configure", mortgageabilityfigures: [770, 1000, 460] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MortgageabilityRatioSpec, MortgageabilityRatioResult>("mortgageabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MortgageabilityRatioSpec, MortgageabilityRatioResult>("mortgageabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-mortgageabilityfigures", () =>
      trap<MortgageabilityRatioSpec, MortgageabilityRatioResult>("mortgageabilityRatio", { name: "other", op: "configure", mortgageabilityfigures: [] })));
    lines.push(`clean ${describe(mortgageabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(mortgageabilityRatio({ name: "main", op: "configure", mortgageabilityfigures: [770, 1000, 460] })));
    const g = gate({ question: "finish mortgageability-ratio?" });
    const status = mortgageabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
