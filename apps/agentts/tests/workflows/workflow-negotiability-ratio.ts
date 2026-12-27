// negotiability-ratio trap test workflow (sequence 2026-12-25cg slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  negotiabilityRatio,
  type NegotiabilityRatioResult,
  type NegotiabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NegotiabilityRatioInput { mode: string; label: string }
export interface NegotiabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NegotiabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NegotiabilityRatioInput,
): NegotiabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(negotiabilityRatio({ name: "main", op: "configure", negotiabilityfigures: [790, 1000, 440] })));
    lines.push(describe(negotiabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(negotiabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(negotiabilityRatio({ name: "main", op: "configure", negotiabilityfigures: [790, 1000, 440] })));
    lines.push(attempt("bad-op", () => negotiabilityRatio({ name: "main", op: "peek" } as unknown as NegotiabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => negotiabilityRatio({ name: "main", op: "configure", negotiabilityfigures: [790, 1000, 440] })));
    lines.push(attempt("query-before-configure", () => negotiabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-negotiabilityfigures", () => negotiabilityRatio({ name: "other", op: "configure", negotiabilityfigures: [] } as unknown as NegotiabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => negotiabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as NegotiabilityRatioSpec)));
    lines.push(attempt("negotiabilityfigures-on-query", () => negotiabilityRatio({ name: "main", op: "query", negotiabilityfigures: [790, 1000, 440], probe: 1 } as unknown as NegotiabilityRatioSpec)));
    lines.push(attempt("secret-name", () => negotiabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => negotiabilityRatio({ name: "main", op: "status", password: "x" } as unknown as NegotiabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => negotiabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as NegotiabilityRatioSpec)));
    lines.push(`clean ${describe(negotiabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(negotiabilityRatio({ name: "main", op: "configure", negotiabilityfigures: [790, 1000, 440] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NegotiabilityRatioSpec, NegotiabilityRatioResult>("negotiabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NegotiabilityRatioSpec, NegotiabilityRatioResult>("negotiabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-negotiabilityfigures", () =>
      trap<NegotiabilityRatioSpec, NegotiabilityRatioResult>("negotiabilityRatio", { name: "other", op: "configure", negotiabilityfigures: [] })));
    lines.push(`clean ${describe(negotiabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(negotiabilityRatio({ name: "main", op: "configure", negotiabilityfigures: [790, 1000, 440] })));
    const g = gate({ question: "finish negotiability-ratio?" });
    const status = negotiabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
