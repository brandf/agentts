// incurred-loss-ratio trap test workflow (sequence 2026-12-25at slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  incurredLossRatio,
  type IncurredLossRatioResult,
  type IncurredLossRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface IncurredLossRatioInput { mode: string; label: string }
export interface IncurredLossRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: IncurredLossRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: IncurredLossRatioInput,
): IncurredLossRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(incurredLossRatio({ name: "main", op: "configure", incurredlossfigures: [680, 1000, 520] })));
    lines.push(describe(incurredLossRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(incurredLossRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(incurredLossRatio({ name: "main", op: "configure", incurredlossfigures: [680, 1000, 520] })));
    lines.push(attempt("bad-op", () => incurredLossRatio({ name: "main", op: "peek" } as unknown as IncurredLossRatioSpec)));
    lines.push(attempt("reconfigure", () => incurredLossRatio({ name: "main", op: "configure", incurredlossfigures: [680, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => incurredLossRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-incurredlossfigures", () => incurredLossRatio({ name: "other", op: "configure", incurredlossfigures: [] } as unknown as IncurredLossRatioSpec)));
    lines.push(attempt("bad-probe", () => incurredLossRatio({ name: "main", op: "query", probe: 0 } as unknown as IncurredLossRatioSpec)));
    lines.push(attempt("incurredlossfigures-on-query", () => incurredLossRatio({ name: "main", op: "query", incurredlossfigures: [680, 1000, 520], probe: 1 } as unknown as IncurredLossRatioSpec)));
    lines.push(attempt("secret-name", () => incurredLossRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => incurredLossRatio({ name: "main", op: "status", password: "x" } as unknown as IncurredLossRatioSpec)));
    lines.push(attempt("unknown-field", () => incurredLossRatio({ name: "main", op: "status", retries: 3 } as unknown as IncurredLossRatioSpec)));
    lines.push(`clean ${describe(incurredLossRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(incurredLossRatio({ name: "main", op: "configure", incurredlossfigures: [680, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<IncurredLossRatioSpec, IncurredLossRatioResult>("incurredLossRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<IncurredLossRatioSpec, IncurredLossRatioResult>("incurredLossRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-incurredlossfigures", () =>
      trap<IncurredLossRatioSpec, IncurredLossRatioResult>("incurredLossRatio", { name: "other", op: "configure", incurredlossfigures: [] })));
    lines.push(`clean ${describe(incurredLossRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(incurredLossRatio({ name: "main", op: "configure", incurredlossfigures: [680, 1000, 520] })));
    const g = gate({ question: "finish incurred-loss-ratio?" });
    const status = incurredLossRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
