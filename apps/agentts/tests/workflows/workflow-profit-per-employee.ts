// profit-per-employee trap test workflow (sequence 2026-12-25al slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  profitPerEmployee,
  type ProfitPerEmployeeResult,
  type ProfitPerEmployeeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ProfitPerEmployeeInput { mode: string; label: string }
export interface ProfitPerEmployeeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ProfitPerEmployeeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ProfitPerEmployeeInput,
): ProfitPerEmployeeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(profitPerEmployee({ name: "main", op: "configure", profitemployeefigures: [200, 25, 1000] })));
    lines.push(describe(profitPerEmployee({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(profitPerEmployee({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(profitPerEmployee({ name: "main", op: "configure", profitemployeefigures: [200, 25, 1000] })));
    lines.push(attempt("bad-op", () => profitPerEmployee({ name: "main", op: "peek" } as unknown as ProfitPerEmployeeSpec)));
    lines.push(attempt("reconfigure", () => profitPerEmployee({ name: "main", op: "configure", profitemployeefigures: [200, 25, 1000] })));
    lines.push(attempt("query-before-configure", () => profitPerEmployee({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-profitemployeefigures", () => profitPerEmployee({ name: "other", op: "configure", profitemployeefigures: [] } as unknown as ProfitPerEmployeeSpec)));
    lines.push(attempt("bad-probe", () => profitPerEmployee({ name: "main", op: "query", probe: 0 } as unknown as ProfitPerEmployeeSpec)));
    lines.push(attempt("profitemployeefigures-on-query", () => profitPerEmployee({ name: "main", op: "query", profitemployeefigures: [200, 25, 1000], probe: 1 } as unknown as ProfitPerEmployeeSpec)));
    lines.push(attempt("secret-name", () => profitPerEmployee({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => profitPerEmployee({ name: "main", op: "status", password: "x" } as unknown as ProfitPerEmployeeSpec)));
    lines.push(attempt("unknown-field", () => profitPerEmployee({ name: "main", op: "status", retries: 3 } as unknown as ProfitPerEmployeeSpec)));
    lines.push(`clean ${describe(profitPerEmployee({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(profitPerEmployee({ name: "main", op: "configure", profitemployeefigures: [200, 25, 1000] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ProfitPerEmployeeSpec, ProfitPerEmployeeResult>("profitPerEmployee", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ProfitPerEmployeeSpec, ProfitPerEmployeeResult>("profitPerEmployee", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-profitemployeefigures", () =>
      trap<ProfitPerEmployeeSpec, ProfitPerEmployeeResult>("profitPerEmployee", { name: "other", op: "configure", profitemployeefigures: [] })));
    lines.push(`clean ${describe(profitPerEmployee({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(profitPerEmployee({ name: "main", op: "configure", profitemployeefigures: [200, 25, 1000] })));
    const g = gate({ question: "finish profit-per-employee?" });
    const status = profitPerEmployee({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
