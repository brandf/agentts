// theils-u trap test workflow (PM 2026-12-25b slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  theilsU,
  type TheilsUResult,
  type TheilsUSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TheilsUInput { mode: string; label: string }
export interface TheilsUOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TheilsUResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TheilsUInput,
): TheilsUOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(theilsU({ name: "main", op: "configure", table: [[10, 5], [3, 12]] })));
    lines.push(describe(theilsU({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(theilsU({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(theilsU({ name: "main", op: "configure", table: [[10, 5], [3, 12]] })));
    lines.push(attempt("bad-op", () => theilsU({ name: "main", op: "peek" } as unknown as TheilsUSpec)));
    lines.push(attempt("reconfigure", () => theilsU({ name: "main", op: "configure", table: [[10, 5], [3, 12]] })));
    lines.push(attempt("query-before-configure", () => theilsU({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-table", () => theilsU({ name: "other", op: "configure", table: [[1, 2]] } as unknown as TheilsUSpec)));
    lines.push(attempt("bad-probe", () => theilsU({ name: "main", op: "query", probe: 0 } as unknown as TheilsUSpec)));
    lines.push(attempt("table-on-query", () => theilsU({ name: "main", op: "query", table: [[10, 5], [3, 12]], probe: 1 } as unknown as TheilsUSpec)));
    lines.push(attempt("secret-name", () => theilsU({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => theilsU({ name: "main", op: "status", password: "x" } as unknown as TheilsUSpec)));
    lines.push(attempt("unknown-field", () => theilsU({ name: "main", op: "status", retries: 3 } as unknown as TheilsUSpec)));
    lines.push(`clean ${describe(theilsU({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(theilsU({ name: "main", op: "configure", table: [[10, 5], [3, 12]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TheilsUSpec, TheilsUResult>("theilsU", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TheilsUSpec, TheilsUResult>("theilsU", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-table", () =>
      trap<TheilsUSpec, TheilsUResult>("theilsU", { name: "other", op: "configure", table: [[1, 2]] })));
    lines.push(`clean ${describe(theilsU({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(theilsU({ name: "main", op: "configure", table: [[10, 5], [3, 12]] })));
    const g = gate({ question: "finish theils-u?" });
    const status = theilsU({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
