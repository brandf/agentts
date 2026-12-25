// theil-index trap test workflow (PM 2026-12-25o slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  theilIndex,
  type TheilIndexResult,
  type TheilIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TheilIndexInput { mode: string; label: string }
export interface TheilIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TheilIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TheilIndexInput,
): TheilIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(theilIndex({ name: "main", op: "configure", incomes: [10, 20, 40, 80] })));
    lines.push(describe(theilIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(theilIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(theilIndex({ name: "main", op: "configure", incomes: [10, 20, 40, 80] })));
    lines.push(attempt("bad-op", () => theilIndex({ name: "main", op: "peek" } as unknown as TheilIndexSpec)));
    lines.push(attempt("reconfigure", () => theilIndex({ name: "main", op: "configure", incomes: [10, 20, 40, 80] })));
    lines.push(attempt("query-before-configure", () => theilIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-incomes", () => theilIndex({ name: "other", op: "configure", incomes: [] } as unknown as TheilIndexSpec)));
    lines.push(attempt("bad-probe", () => theilIndex({ name: "main", op: "query", probe: 0 } as unknown as TheilIndexSpec)));
    lines.push(attempt("incomes-on-query", () => theilIndex({ name: "main", op: "query", incomes: [10, 20, 40, 80], probe: 1 } as unknown as TheilIndexSpec)));
    lines.push(attempt("secret-name", () => theilIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => theilIndex({ name: "main", op: "status", password: "x" } as unknown as TheilIndexSpec)));
    lines.push(attempt("unknown-field", () => theilIndex({ name: "main", op: "status", retries: 3 } as unknown as TheilIndexSpec)));
    lines.push(`clean ${describe(theilIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(theilIndex({ name: "main", op: "configure", incomes: [10, 20, 40, 80] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TheilIndexSpec, TheilIndexResult>("theilIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TheilIndexSpec, TheilIndexResult>("theilIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-incomes", () =>
      trap<TheilIndexSpec, TheilIndexResult>("theilIndex", { name: "other", op: "configure", incomes: [] })));
    lines.push(`clean ${describe(theilIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(theilIndex({ name: "main", op: "configure", incomes: [10, 20, 40, 80] })));
    const g = gate({ question: "finish theil-index?" });
    const status = theilIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
