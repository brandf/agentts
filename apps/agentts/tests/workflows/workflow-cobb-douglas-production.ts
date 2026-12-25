// cobb-douglas-production trap test workflow (sequence 2026-12-25z slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cobbDouglasProduction,
  type CobbDouglasProductionResult,
  type CobbDouglasProductionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CobbDouglasProductionInput { mode: string; label: string }
export interface CobbDouglasProductionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CobbDouglasProductionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CobbDouglasProductionInput,
): CobbDouglasProductionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cobbDouglasProduction({ name: "main", op: "configure", production: [2, 16, 81, 0.5] })));
    lines.push(describe(cobbDouglasProduction({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cobbDouglasProduction({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cobbDouglasProduction({ name: "main", op: "configure", production: [2, 16, 81, 0.5] })));
    lines.push(attempt("bad-op", () => cobbDouglasProduction({ name: "main", op: "peek" } as unknown as CobbDouglasProductionSpec)));
    lines.push(attempt("reconfigure", () => cobbDouglasProduction({ name: "main", op: "configure", production: [2, 16, 81, 0.5] })));
    lines.push(attempt("query-before-configure", () => cobbDouglasProduction({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-production", () => cobbDouglasProduction({ name: "other", op: "configure", production: [] } as unknown as CobbDouglasProductionSpec)));
    lines.push(attempt("bad-probe", () => cobbDouglasProduction({ name: "main", op: "query", probe: 0 } as unknown as CobbDouglasProductionSpec)));
    lines.push(attempt("production-on-query", () => cobbDouglasProduction({ name: "main", op: "query", production: [2, 16, 81, 0.5], probe: 1 } as unknown as CobbDouglasProductionSpec)));
    lines.push(attempt("secret-name", () => cobbDouglasProduction({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cobbDouglasProduction({ name: "main", op: "status", password: "x" } as unknown as CobbDouglasProductionSpec)));
    lines.push(attempt("unknown-field", () => cobbDouglasProduction({ name: "main", op: "status", retries: 3 } as unknown as CobbDouglasProductionSpec)));
    lines.push(`clean ${describe(cobbDouglasProduction({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cobbDouglasProduction({ name: "main", op: "configure", production: [2, 16, 81, 0.5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CobbDouglasProductionSpec, CobbDouglasProductionResult>("cobbDouglasProduction", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CobbDouglasProductionSpec, CobbDouglasProductionResult>("cobbDouglasProduction", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-production", () =>
      trap<CobbDouglasProductionSpec, CobbDouglasProductionResult>("cobbDouglasProduction", { name: "other", op: "configure", production: [] })));
    lines.push(`clean ${describe(cobbDouglasProduction({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cobbDouglasProduction({ name: "main", op: "configure", production: [2, 16, 81, 0.5] })));
    const g = gate({ question: "finish cobb-douglas-production?" });
    const status = cobbDouglasProduction({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
