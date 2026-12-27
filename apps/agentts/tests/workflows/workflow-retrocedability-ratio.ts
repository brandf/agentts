// retrocedability-ratio trap test workflow (sequence 2026-12-25cg slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  retrocedabilityRatio,
  type RetrocedabilityRatioResult,
  type RetrocedabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RetrocedabilityRatioInput { mode: string; label: string }
export interface RetrocedabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RetrocedabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RetrocedabilityRatioInput,
): RetrocedabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(retrocedabilityRatio({ name: "main", op: "configure", retrocedabilityfigures: [630, 1000, 310] })));
    lines.push(describe(retrocedabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(retrocedabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(retrocedabilityRatio({ name: "main", op: "configure", retrocedabilityfigures: [630, 1000, 310] })));
    lines.push(attempt("bad-op", () => retrocedabilityRatio({ name: "main", op: "peek" } as unknown as RetrocedabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => retrocedabilityRatio({ name: "main", op: "configure", retrocedabilityfigures: [630, 1000, 310] })));
    lines.push(attempt("query-before-configure", () => retrocedabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-retrocedabilityfigures", () => retrocedabilityRatio({ name: "other", op: "configure", retrocedabilityfigures: [] } as unknown as RetrocedabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => retrocedabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RetrocedabilityRatioSpec)));
    lines.push(attempt("retrocedabilityfigures-on-query", () => retrocedabilityRatio({ name: "main", op: "query", retrocedabilityfigures: [630, 1000, 310], probe: 1 } as unknown as RetrocedabilityRatioSpec)));
    lines.push(attempt("secret-name", () => retrocedabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => retrocedabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RetrocedabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => retrocedabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RetrocedabilityRatioSpec)));
    lines.push(`clean ${describe(retrocedabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(retrocedabilityRatio({ name: "main", op: "configure", retrocedabilityfigures: [630, 1000, 310] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RetrocedabilityRatioSpec, RetrocedabilityRatioResult>("retrocedabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RetrocedabilityRatioSpec, RetrocedabilityRatioResult>("retrocedabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-retrocedabilityfigures", () =>
      trap<RetrocedabilityRatioSpec, RetrocedabilityRatioResult>("retrocedabilityRatio", { name: "other", op: "configure", retrocedabilityfigures: [] })));
    lines.push(`clean ${describe(retrocedabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(retrocedabilityRatio({ name: "main", op: "configure", retrocedabilityfigures: [630, 1000, 310] })));
    const g = gate({ question: "finish retrocedability-ratio?" });
    const status = retrocedabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
