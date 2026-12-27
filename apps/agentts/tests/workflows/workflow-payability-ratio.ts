// payability-ratio trap test workflow (sequence 2026-12-25ck slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  payabilityRatio,
  type PayabilityRatioResult,
  type PayabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PayabilityRatioInput { mode: string; label: string }
export interface PayabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PayabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PayabilityRatioInput,
): PayabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(payabilityRatio({ name: "main", op: "configure", payabilityfigures: [760, 1000, 510] })));
    lines.push(describe(payabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(payabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(payabilityRatio({ name: "main", op: "configure", payabilityfigures: [760, 1000, 510] })));
    lines.push(attempt("bad-op", () => payabilityRatio({ name: "main", op: "peek" } as unknown as PayabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => payabilityRatio({ name: "main", op: "configure", payabilityfigures: [760, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => payabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-payabilityfigures", () => payabilityRatio({ name: "other", op: "configure", payabilityfigures: [] } as unknown as PayabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => payabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PayabilityRatioSpec)));
    lines.push(attempt("payabilityfigures-on-query", () => payabilityRatio({ name: "main", op: "query", payabilityfigures: [760, 1000, 510], probe: 1 } as unknown as PayabilityRatioSpec)));
    lines.push(attempt("secret-name", () => payabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => payabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PayabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => payabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PayabilityRatioSpec)));
    lines.push(`clean ${describe(payabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(payabilityRatio({ name: "main", op: "configure", payabilityfigures: [760, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PayabilityRatioSpec, PayabilityRatioResult>("payabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PayabilityRatioSpec, PayabilityRatioResult>("payabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-payabilityfigures", () =>
      trap<PayabilityRatioSpec, PayabilityRatioResult>("payabilityRatio", { name: "other", op: "configure", payabilityfigures: [] })));
    lines.push(`clean ${describe(payabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(payabilityRatio({ name: "main", op: "configure", payabilityfigures: [760, 1000, 510] })));
    const g = gate({ question: "finish payability-ratio?" });
    const status = payabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
