// cancellability-ratio trap test workflow (sequence 2026-12-25be slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cancellabilityRatio,
  type CancellabilityRatioResult,
  type CancellabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CancellabilityRatioInput { mode: string; label: string }
export interface CancellabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CancellabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CancellabilityRatioInput,
): CancellabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cancellabilityRatio({ name: "main", op: "configure", cancellabilityfigures: [720, 1000, 540] })));
    lines.push(describe(cancellabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cancellabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cancellabilityRatio({ name: "main", op: "configure", cancellabilityfigures: [720, 1000, 540] })));
    lines.push(attempt("bad-op", () => cancellabilityRatio({ name: "main", op: "peek" } as unknown as CancellabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => cancellabilityRatio({ name: "main", op: "configure", cancellabilityfigures: [720, 1000, 540] })));
    lines.push(attempt("query-before-configure", () => cancellabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cancellabilityfigures", () => cancellabilityRatio({ name: "other", op: "configure", cancellabilityfigures: [] } as unknown as CancellabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => cancellabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CancellabilityRatioSpec)));
    lines.push(attempt("cancellabilityfigures-on-query", () => cancellabilityRatio({ name: "main", op: "query", cancellabilityfigures: [720, 1000, 540], probe: 1 } as unknown as CancellabilityRatioSpec)));
    lines.push(attempt("secret-name", () => cancellabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cancellabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CancellabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => cancellabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CancellabilityRatioSpec)));
    lines.push(`clean ${describe(cancellabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cancellabilityRatio({ name: "main", op: "configure", cancellabilityfigures: [720, 1000, 540] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CancellabilityRatioSpec, CancellabilityRatioResult>("cancellabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CancellabilityRatioSpec, CancellabilityRatioResult>("cancellabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cancellabilityfigures", () =>
      trap<CancellabilityRatioSpec, CancellabilityRatioResult>("cancellabilityRatio", { name: "other", op: "configure", cancellabilityfigures: [] })));
    lines.push(`clean ${describe(cancellabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cancellabilityRatio({ name: "main", op: "configure", cancellabilityfigures: [720, 1000, 540] })));
    const g = gate({ question: "finish cancellability-ratio?" });
    const status = cancellabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
