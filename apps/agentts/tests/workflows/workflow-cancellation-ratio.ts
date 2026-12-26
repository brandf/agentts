// cancellation-ratio trap test workflow (sequence 2026-12-25au slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cancellationRatio,
  type CancellationRatioResult,
  type CancellationRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CancellationRatioInput { mode: string; label: string }
export interface CancellationRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CancellationRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CancellationRatioInput,
): CancellationRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cancellationRatio({ name: "main", op: "configure", cancellationfigures: [110, 1000, 70] })));
    lines.push(describe(cancellationRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cancellationRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cancellationRatio({ name: "main", op: "configure", cancellationfigures: [110, 1000, 70] })));
    lines.push(attempt("bad-op", () => cancellationRatio({ name: "main", op: "peek" } as unknown as CancellationRatioSpec)));
    lines.push(attempt("reconfigure", () => cancellationRatio({ name: "main", op: "configure", cancellationfigures: [110, 1000, 70] })));
    lines.push(attempt("query-before-configure", () => cancellationRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cancellationfigures", () => cancellationRatio({ name: "other", op: "configure", cancellationfigures: [] } as unknown as CancellationRatioSpec)));
    lines.push(attempt("bad-probe", () => cancellationRatio({ name: "main", op: "query", probe: 0 } as unknown as CancellationRatioSpec)));
    lines.push(attempt("cancellationfigures-on-query", () => cancellationRatio({ name: "main", op: "query", cancellationfigures: [110, 1000, 70], probe: 1 } as unknown as CancellationRatioSpec)));
    lines.push(attempt("secret-name", () => cancellationRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cancellationRatio({ name: "main", op: "status", password: "x" } as unknown as CancellationRatioSpec)));
    lines.push(attempt("unknown-field", () => cancellationRatio({ name: "main", op: "status", retries: 3 } as unknown as CancellationRatioSpec)));
    lines.push(`clean ${describe(cancellationRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cancellationRatio({ name: "main", op: "configure", cancellationfigures: [110, 1000, 70] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CancellationRatioSpec, CancellationRatioResult>("cancellationRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CancellationRatioSpec, CancellationRatioResult>("cancellationRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cancellationfigures", () =>
      trap<CancellationRatioSpec, CancellationRatioResult>("cancellationRatio", { name: "other", op: "configure", cancellationfigures: [] })));
    lines.push(`clean ${describe(cancellationRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cancellationRatio({ name: "main", op: "configure", cancellationfigures: [110, 1000, 70] })));
    const g = gate({ question: "finish cancellation-ratio?" });
    const status = cancellationRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
