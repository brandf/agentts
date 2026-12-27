// invoicability-ratio trap test workflow (sequence 2026-12-25ck slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  invoicabilityRatio,
  type InvoicabilityRatioResult,
  type InvoicabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InvoicabilityRatioInput { mode: string; label: string }
export interface InvoicabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InvoicabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InvoicabilityRatioInput,
): InvoicabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(invoicabilityRatio({ name: "main", op: "configure", invoicabilityfigures: [880, 1000, 640] })));
    lines.push(describe(invoicabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(invoicabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(invoicabilityRatio({ name: "main", op: "configure", invoicabilityfigures: [880, 1000, 640] })));
    lines.push(attempt("bad-op", () => invoicabilityRatio({ name: "main", op: "peek" } as unknown as InvoicabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => invoicabilityRatio({ name: "main", op: "configure", invoicabilityfigures: [880, 1000, 640] })));
    lines.push(attempt("query-before-configure", () => invoicabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-invoicabilityfigures", () => invoicabilityRatio({ name: "other", op: "configure", invoicabilityfigures: [] } as unknown as InvoicabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => invoicabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as InvoicabilityRatioSpec)));
    lines.push(attempt("invoicabilityfigures-on-query", () => invoicabilityRatio({ name: "main", op: "query", invoicabilityfigures: [880, 1000, 640], probe: 1 } as unknown as InvoicabilityRatioSpec)));
    lines.push(attempt("secret-name", () => invoicabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => invoicabilityRatio({ name: "main", op: "status", password: "x" } as unknown as InvoicabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => invoicabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as InvoicabilityRatioSpec)));
    lines.push(`clean ${describe(invoicabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(invoicabilityRatio({ name: "main", op: "configure", invoicabilityfigures: [880, 1000, 640] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InvoicabilityRatioSpec, InvoicabilityRatioResult>("invoicabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InvoicabilityRatioSpec, InvoicabilityRatioResult>("invoicabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-invoicabilityfigures", () =>
      trap<InvoicabilityRatioSpec, InvoicabilityRatioResult>("invoicabilityRatio", { name: "other", op: "configure", invoicabilityfigures: [] })));
    lines.push(`clean ${describe(invoicabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(invoicabilityRatio({ name: "main", op: "configure", invoicabilityfigures: [880, 1000, 640] })));
    const g = gate({ question: "finish invoicability-ratio?" });
    const status = invoicabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
