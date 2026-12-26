// utilization-ratio trap test workflow (sequence 2026-12-25ax slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  utilizationRatio,
  type UtilizationRatioResult,
  type UtilizationRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UtilizationRatioInput { mode: string; label: string }
export interface UtilizationRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UtilizationRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: UtilizationRatioInput,
): UtilizationRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(utilizationRatio({ name: "main", op: "configure", utilizationfigures: [790, 1000, 660] })));
    lines.push(describe(utilizationRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(utilizationRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(utilizationRatio({ name: "main", op: "configure", utilizationfigures: [790, 1000, 660] })));
    lines.push(attempt("bad-op", () => utilizationRatio({ name: "main", op: "peek" } as unknown as UtilizationRatioSpec)));
    lines.push(attempt("reconfigure", () => utilizationRatio({ name: "main", op: "configure", utilizationfigures: [790, 1000, 660] })));
    lines.push(attempt("query-before-configure", () => utilizationRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-utilizationfigures", () => utilizationRatio({ name: "other", op: "configure", utilizationfigures: [] } as unknown as UtilizationRatioSpec)));
    lines.push(attempt("bad-probe", () => utilizationRatio({ name: "main", op: "query", probe: 0 } as unknown as UtilizationRatioSpec)));
    lines.push(attempt("utilizationfigures-on-query", () => utilizationRatio({ name: "main", op: "query", utilizationfigures: [790, 1000, 660], probe: 1 } as unknown as UtilizationRatioSpec)));
    lines.push(attempt("secret-name", () => utilizationRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => utilizationRatio({ name: "main", op: "status", password: "x" } as unknown as UtilizationRatioSpec)));
    lines.push(attempt("unknown-field", () => utilizationRatio({ name: "main", op: "status", retries: 3 } as unknown as UtilizationRatioSpec)));
    lines.push(`clean ${describe(utilizationRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(utilizationRatio({ name: "main", op: "configure", utilizationfigures: [790, 1000, 660] })));
    lines.push(attempt("direct-garbage", () =>
      trap<UtilizationRatioSpec, UtilizationRatioResult>("utilizationRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UtilizationRatioSpec, UtilizationRatioResult>("utilizationRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-utilizationfigures", () =>
      trap<UtilizationRatioSpec, UtilizationRatioResult>("utilizationRatio", { name: "other", op: "configure", utilizationfigures: [] })));
    lines.push(`clean ${describe(utilizationRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(utilizationRatio({ name: "main", op: "configure", utilizationfigures: [790, 1000, 660] })));
    const g = gate({ question: "finish utilization-ratio?" });
    const status = utilizationRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
