// receivability-ratio trap test workflow (sequence 2026-12-25ck slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  receivabilityRatio,
  type ReceivabilityRatioResult,
  type ReceivabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReceivabilityRatioInput { mode: string; label: string }
export interface ReceivabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReceivabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReceivabilityRatioInput,
): ReceivabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(receivabilityRatio({ name: "main", op: "configure", receivabilityfigures: [820, 1000, 570] })));
    lines.push(describe(receivabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(receivabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(receivabilityRatio({ name: "main", op: "configure", receivabilityfigures: [820, 1000, 570] })));
    lines.push(attempt("bad-op", () => receivabilityRatio({ name: "main", op: "peek" } as unknown as ReceivabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => receivabilityRatio({ name: "main", op: "configure", receivabilityfigures: [820, 1000, 570] })));
    lines.push(attempt("query-before-configure", () => receivabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-receivabilityfigures", () => receivabilityRatio({ name: "other", op: "configure", receivabilityfigures: [] } as unknown as ReceivabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => receivabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ReceivabilityRatioSpec)));
    lines.push(attempt("receivabilityfigures-on-query", () => receivabilityRatio({ name: "main", op: "query", receivabilityfigures: [820, 1000, 570], probe: 1 } as unknown as ReceivabilityRatioSpec)));
    lines.push(attempt("secret-name", () => receivabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => receivabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ReceivabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => receivabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ReceivabilityRatioSpec)));
    lines.push(`clean ${describe(receivabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(receivabilityRatio({ name: "main", op: "configure", receivabilityfigures: [820, 1000, 570] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReceivabilityRatioSpec, ReceivabilityRatioResult>("receivabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReceivabilityRatioSpec, ReceivabilityRatioResult>("receivabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-receivabilityfigures", () =>
      trap<ReceivabilityRatioSpec, ReceivabilityRatioResult>("receivabilityRatio", { name: "other", op: "configure", receivabilityfigures: [] })));
    lines.push(`clean ${describe(receivabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(receivabilityRatio({ name: "main", op: "configure", receivabilityfigures: [820, 1000, 570] })));
    const g = gate({ question: "finish receivability-ratio?" });
    const status = receivabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
