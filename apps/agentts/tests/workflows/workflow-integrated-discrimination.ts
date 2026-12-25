// integrated-discrimination trap test workflow (PM 2026-12-25i slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  integratedDiscrimination,
  type IntegratedDiscriminationResult,
  type IntegratedDiscriminationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface IntegratedDiscriminationInput { mode: string; label: string }
export interface IntegratedDiscriminationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: IntegratedDiscriminationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: IntegratedDiscriminationInput,
): IntegratedDiscriminationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(integratedDiscrimination({ name: "main", op: "configure", oldprobabilities: [0.6, 0.7, 0.4, 0.3, 0.8], newprobabilities: [0.8, 0.85, 0.2, 0.1, 0.9], outcomes: [1, 1, 0, 0, 1] })));
    lines.push(describe(integratedDiscrimination({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(integratedDiscrimination({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(integratedDiscrimination({ name: "main", op: "configure", oldprobabilities: [0.6, 0.7, 0.4, 0.3, 0.8], newprobabilities: [0.8, 0.85, 0.2, 0.1, 0.9], outcomes: [1, 1, 0, 0, 1] })));
    lines.push(attempt("bad-op", () => integratedDiscrimination({ name: "main", op: "peek" } as unknown as IntegratedDiscriminationSpec)));
    lines.push(attempt("reconfigure", () => integratedDiscrimination({ name: "main", op: "configure", oldprobabilities: [0.6, 0.7, 0.4, 0.3, 0.8], newprobabilities: [0.8, 0.85, 0.2, 0.1, 0.9], outcomes: [1, 1, 0, 0, 1] })));
    lines.push(attempt("query-before-configure", () => integratedDiscrimination({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-oldprobabilities", () => integratedDiscrimination({ name: "other", op: "configure", oldprobabilities: [0.6], newprobabilities: [0.8, 0.85, 0.2, 0.1, 0.9], outcomes: [1, 1, 0, 0, 1] } as unknown as IntegratedDiscriminationSpec)));
    lines.push(attempt("bad-newprobabilities", () => integratedDiscrimination({ name: "other", op: "configure", oldprobabilities: [0.6, 0.7, 0.4, 0.3, 0.8], newprobabilities: [0.8], outcomes: [1, 1, 0, 0, 1] } as unknown as IntegratedDiscriminationSpec)));
    lines.push(attempt("bad-outcomes", () => integratedDiscrimination({ name: "other", op: "configure", oldprobabilities: [0.6, 0.7, 0.4, 0.3, 0.8], newprobabilities: [0.8, 0.85, 0.2, 0.1, 0.9], outcomes: [1] } as unknown as IntegratedDiscriminationSpec)));
    lines.push(attempt("bad-probe", () => integratedDiscrimination({ name: "main", op: "query", probe: 0 } as unknown as IntegratedDiscriminationSpec)));
    lines.push(attempt("oldprobabilities-on-query", () => integratedDiscrimination({ name: "main", op: "query", oldprobabilities: [0.6, 0.7, 0.4, 0.3, 0.8], probe: 1 } as unknown as IntegratedDiscriminationSpec)));
    lines.push(attempt("secret-name", () => integratedDiscrimination({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => integratedDiscrimination({ name: "main", op: "status", password: "x" } as unknown as IntegratedDiscriminationSpec)));
    lines.push(attempt("unknown-field", () => integratedDiscrimination({ name: "main", op: "status", retries: 3 } as unknown as IntegratedDiscriminationSpec)));
    lines.push(`clean ${describe(integratedDiscrimination({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(integratedDiscrimination({ name: "main", op: "configure", oldprobabilities: [0.6, 0.7, 0.4, 0.3, 0.8], newprobabilities: [0.8, 0.85, 0.2, 0.1, 0.9], outcomes: [1, 1, 0, 0, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<IntegratedDiscriminationSpec, IntegratedDiscriminationResult>("integratedDiscrimination", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<IntegratedDiscriminationSpec, IntegratedDiscriminationResult>("integratedDiscrimination", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-outcomes", () =>
      trap<IntegratedDiscriminationSpec, IntegratedDiscriminationResult>("integratedDiscrimination", { name: "other", op: "configure", oldprobabilities: [0.6, 0.7, 0.4, 0.3, 0.8], newprobabilities: [0.8, 0.85, 0.2, 0.1, 0.9], outcomes: [1] })));
    lines.push(`clean ${describe(integratedDiscrimination({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(integratedDiscrimination({ name: "main", op: "configure", oldprobabilities: [0.6, 0.7, 0.4, 0.3, 0.8], newprobabilities: [0.8, 0.85, 0.2, 0.1, 0.9], outcomes: [1, 1, 0, 0, 1] })));
    const g = gate({ question: "finish integrated-discrimination?" });
    const status = integratedDiscrimination({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
