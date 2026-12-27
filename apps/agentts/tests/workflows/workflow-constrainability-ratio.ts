// constrainability-ratio trap test workflow (sequence 2026-12-25ca slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  constrainabilityRatio,
  type ConstrainabilityRatioResult,
  type ConstrainabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConstrainabilityRatioInput { mode: string; label: string }
export interface ConstrainabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ConstrainabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ConstrainabilityRatioInput,
): ConstrainabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(constrainabilityRatio({ name: "main", op: "configure", constrainabilityfigures: [730, 1000, 450] })));
    lines.push(describe(constrainabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(constrainabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(constrainabilityRatio({ name: "main", op: "configure", constrainabilityfigures: [730, 1000, 450] })));
    lines.push(attempt("bad-op", () => constrainabilityRatio({ name: "main", op: "peek" } as unknown as ConstrainabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => constrainabilityRatio({ name: "main", op: "configure", constrainabilityfigures: [730, 1000, 450] })));
    lines.push(attempt("query-before-configure", () => constrainabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-constrainabilityfigures", () => constrainabilityRatio({ name: "other", op: "configure", constrainabilityfigures: [] } as unknown as ConstrainabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => constrainabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ConstrainabilityRatioSpec)));
    lines.push(attempt("constrainabilityfigures-on-query", () => constrainabilityRatio({ name: "main", op: "query", constrainabilityfigures: [730, 1000, 450], probe: 1 } as unknown as ConstrainabilityRatioSpec)));
    lines.push(attempt("secret-name", () => constrainabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => constrainabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ConstrainabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => constrainabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ConstrainabilityRatioSpec)));
    lines.push(`clean ${describe(constrainabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(constrainabilityRatio({ name: "main", op: "configure", constrainabilityfigures: [730, 1000, 450] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ConstrainabilityRatioSpec, ConstrainabilityRatioResult>("constrainabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConstrainabilityRatioSpec, ConstrainabilityRatioResult>("constrainabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-constrainabilityfigures", () =>
      trap<ConstrainabilityRatioSpec, ConstrainabilityRatioResult>("constrainabilityRatio", { name: "other", op: "configure", constrainabilityfigures: [] })));
    lines.push(`clean ${describe(constrainabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(constrainabilityRatio({ name: "main", op: "configure", constrainabilityfigures: [730, 1000, 450] })));
    const g = gate({ question: "finish constrainability-ratio?" });
    const status = constrainabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
