// sales-per-employee trap test workflow (sequence 2026-12-25ak slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  salesPerEmployee,
  type SalesPerEmployeeResult,
  type SalesPerEmployeeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SalesPerEmployeeInput { mode: string; label: string }
export interface SalesPerEmployeeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SalesPerEmployeeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SalesPerEmployeeInput,
): SalesPerEmployeeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(salesPerEmployee({ name: "main", op: "configure", salesemployeefigures: [1000, 25, 100] })));
    lines.push(describe(salesPerEmployee({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(salesPerEmployee({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(salesPerEmployee({ name: "main", op: "configure", salesemployeefigures: [1000, 25, 100] })));
    lines.push(attempt("bad-op", () => salesPerEmployee({ name: "main", op: "peek" } as unknown as SalesPerEmployeeSpec)));
    lines.push(attempt("reconfigure", () => salesPerEmployee({ name: "main", op: "configure", salesemployeefigures: [1000, 25, 100] })));
    lines.push(attempt("query-before-configure", () => salesPerEmployee({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-salesemployeefigures", () => salesPerEmployee({ name: "other", op: "configure", salesemployeefigures: [] } as unknown as SalesPerEmployeeSpec)));
    lines.push(attempt("bad-probe", () => salesPerEmployee({ name: "main", op: "query", probe: 0 } as unknown as SalesPerEmployeeSpec)));
    lines.push(attempt("salesemployeefigures-on-query", () => salesPerEmployee({ name: "main", op: "query", salesemployeefigures: [1000, 25, 100], probe: 1 } as unknown as SalesPerEmployeeSpec)));
    lines.push(attempt("secret-name", () => salesPerEmployee({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => salesPerEmployee({ name: "main", op: "status", password: "x" } as unknown as SalesPerEmployeeSpec)));
    lines.push(attempt("unknown-field", () => salesPerEmployee({ name: "main", op: "status", retries: 3 } as unknown as SalesPerEmployeeSpec)));
    lines.push(`clean ${describe(salesPerEmployee({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(salesPerEmployee({ name: "main", op: "configure", salesemployeefigures: [1000, 25, 100] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SalesPerEmployeeSpec, SalesPerEmployeeResult>("salesPerEmployee", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SalesPerEmployeeSpec, SalesPerEmployeeResult>("salesPerEmployee", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-salesemployeefigures", () =>
      trap<SalesPerEmployeeSpec, SalesPerEmployeeResult>("salesPerEmployee", { name: "other", op: "configure", salesemployeefigures: [] })));
    lines.push(`clean ${describe(salesPerEmployee({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(salesPerEmployee({ name: "main", op: "configure", salesemployeefigures: [1000, 25, 100] })));
    const g = gate({ question: "finish sales-per-employee?" });
    const status = salesPerEmployee({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
