// broilability-ratio trap test workflow (sequence 2026-12-25dd slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  broilabilityRatio,
  type BroilabilityRatioResult,
  type BroilabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BroilabilityRatioInput { mode: string; label: string }
export interface BroilabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BroilabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BroilabilityRatioInput,
): BroilabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(broilabilityRatio({ name: "main", op: "configure", broilabilityfigures: [760, 1000, 390] })));
    lines.push(describe(broilabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(broilabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(broilabilityRatio({ name: "main", op: "configure", broilabilityfigures: [760, 1000, 390] })));
    lines.push(attempt("bad-op", () => broilabilityRatio({ name: "main", op: "peek" } as unknown as BroilabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => broilabilityRatio({ name: "main", op: "configure", broilabilityfigures: [760, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => broilabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-broilabilityfigures", () => broilabilityRatio({ name: "other", op: "configure", broilabilityfigures: [] } as unknown as BroilabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => broilabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BroilabilityRatioSpec)));
    lines.push(attempt("broilabilityfigures-on-query", () => broilabilityRatio({ name: "main", op: "query", broilabilityfigures: [760, 1000, 390], probe: 1 } as unknown as BroilabilityRatioSpec)));
    lines.push(attempt("secret-name", () => broilabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => broilabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BroilabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => broilabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BroilabilityRatioSpec)));
    lines.push(`clean ${describe(broilabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(broilabilityRatio({ name: "main", op: "configure", broilabilityfigures: [760, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BroilabilityRatioSpec, BroilabilityRatioResult>("broilabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BroilabilityRatioSpec, BroilabilityRatioResult>("broilabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-broilabilityfigures", () =>
      trap<BroilabilityRatioSpec, BroilabilityRatioResult>("broilabilityRatio", { name: "other", op: "configure", broilabilityfigures: [] })));
    lines.push(`clean ${describe(broilabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(broilabilityRatio({ name: "main", op: "configure", broilabilityfigures: [760, 1000, 390] })));
    const g = gate({ question: "finish broilability-ratio?" });
    const status = broilabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
