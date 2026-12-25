// hoover-index trap test workflow (PM 2026-12-25o slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hooverIndex,
  type HooverIndexResult,
  type HooverIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HooverIndexInput { mode: string; label: string }
export interface HooverIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HooverIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HooverIndexInput,
): HooverIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hooverIndex({ name: "main", op: "configure", incomes: [10, 20, 40, 80] })));
    lines.push(describe(hooverIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hooverIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hooverIndex({ name: "main", op: "configure", incomes: [10, 20, 40, 80] })));
    lines.push(attempt("bad-op", () => hooverIndex({ name: "main", op: "peek" } as unknown as HooverIndexSpec)));
    lines.push(attempt("reconfigure", () => hooverIndex({ name: "main", op: "configure", incomes: [10, 20, 40, 80] })));
    lines.push(attempt("query-before-configure", () => hooverIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-incomes", () => hooverIndex({ name: "other", op: "configure", incomes: [] } as unknown as HooverIndexSpec)));
    lines.push(attempt("bad-probe", () => hooverIndex({ name: "main", op: "query", probe: 0 } as unknown as HooverIndexSpec)));
    lines.push(attempt("incomes-on-query", () => hooverIndex({ name: "main", op: "query", incomes: [10, 20, 40, 80], probe: 1 } as unknown as HooverIndexSpec)));
    lines.push(attempt("secret-name", () => hooverIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hooverIndex({ name: "main", op: "status", password: "x" } as unknown as HooverIndexSpec)));
    lines.push(attempt("unknown-field", () => hooverIndex({ name: "main", op: "status", retries: 3 } as unknown as HooverIndexSpec)));
    lines.push(`clean ${describe(hooverIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hooverIndex({ name: "main", op: "configure", incomes: [10, 20, 40, 80] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HooverIndexSpec, HooverIndexResult>("hooverIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HooverIndexSpec, HooverIndexResult>("hooverIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-incomes", () =>
      trap<HooverIndexSpec, HooverIndexResult>("hooverIndex", { name: "other", op: "configure", incomes: [] })));
    lines.push(`clean ${describe(hooverIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hooverIndex({ name: "main", op: "configure", incomes: [10, 20, 40, 80] })));
    const g = gate({ question: "finish hoover-index?" });
    const status = hooverIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
