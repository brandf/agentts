// chargeability-ratio trap test workflow (sequence 2026-12-25cj slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  chargeabilityRatio,
  type ChargeabilityRatioResult,
  type ChargeabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ChargeabilityRatioInput { mode: string; label: string }
export interface ChargeabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ChargeabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ChargeabilityRatioInput,
): ChargeabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(chargeabilityRatio({ name: "main", op: "configure", chargeabilityfigures: [730, 1000, 480] })));
    lines.push(describe(chargeabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(chargeabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(chargeabilityRatio({ name: "main", op: "configure", chargeabilityfigures: [730, 1000, 480] })));
    lines.push(attempt("bad-op", () => chargeabilityRatio({ name: "main", op: "peek" } as unknown as ChargeabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => chargeabilityRatio({ name: "main", op: "configure", chargeabilityfigures: [730, 1000, 480] })));
    lines.push(attempt("query-before-configure", () => chargeabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-chargeabilityfigures", () => chargeabilityRatio({ name: "other", op: "configure", chargeabilityfigures: [] } as unknown as ChargeabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => chargeabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ChargeabilityRatioSpec)));
    lines.push(attempt("chargeabilityfigures-on-query", () => chargeabilityRatio({ name: "main", op: "query", chargeabilityfigures: [730, 1000, 480], probe: 1 } as unknown as ChargeabilityRatioSpec)));
    lines.push(attempt("secret-name", () => chargeabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => chargeabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ChargeabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => chargeabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ChargeabilityRatioSpec)));
    lines.push(`clean ${describe(chargeabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(chargeabilityRatio({ name: "main", op: "configure", chargeabilityfigures: [730, 1000, 480] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ChargeabilityRatioSpec, ChargeabilityRatioResult>("chargeabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ChargeabilityRatioSpec, ChargeabilityRatioResult>("chargeabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-chargeabilityfigures", () =>
      trap<ChargeabilityRatioSpec, ChargeabilityRatioResult>("chargeabilityRatio", { name: "other", op: "configure", chargeabilityfigures: [] })));
    lines.push(`clean ${describe(chargeabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(chargeabilityRatio({ name: "main", op: "configure", chargeabilityfigures: [730, 1000, 480] })));
    const g = gate({ question: "finish chargeability-ratio?" });
    const status = chargeabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
