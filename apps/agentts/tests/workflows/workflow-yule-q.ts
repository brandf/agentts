// yule-q trap test workflow (PM 2026-12-24z slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  yuleQ,
  type YuleQResult,
  type YuleQSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface YuleQInput { mode: string; label: string }
export interface YuleQOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: YuleQResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: YuleQInput,
): YuleQOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(yuleQ({ name: "main", op: "configure", table: [[10, 5], [3, 12]] })));
    lines.push(describe(yuleQ({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(yuleQ({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(yuleQ({ name: "main", op: "configure", table: [[10, 5], [3, 12]] })));
    lines.push(attempt("bad-op", () => yuleQ({ name: "main", op: "peek" } as unknown as YuleQSpec)));
    lines.push(attempt("reconfigure", () => yuleQ({ name: "main", op: "configure", table: [[10, 5], [3, 12]] })));
    lines.push(attempt("query-before-configure", () => yuleQ({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-table", () => yuleQ({ name: "other", op: "configure", table: [[1, 2]] } as unknown as YuleQSpec)));
    lines.push(attempt("bad-probe", () => yuleQ({ name: "main", op: "query", probe: 0 } as unknown as YuleQSpec)));
    lines.push(attempt("table-on-query", () => yuleQ({ name: "main", op: "query", table: [[10, 5], [3, 12]], probe: 1 } as unknown as YuleQSpec)));
    lines.push(attempt("secret-name", () => yuleQ({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => yuleQ({ name: "main", op: "status", password: "x" } as unknown as YuleQSpec)));
    lines.push(attempt("unknown-field", () => yuleQ({ name: "main", op: "status", retries: 3 } as unknown as YuleQSpec)));
    lines.push(`clean ${describe(yuleQ({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(yuleQ({ name: "main", op: "configure", table: [[10, 5], [3, 12]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<YuleQSpec, YuleQResult>("yuleQ", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<YuleQSpec, YuleQResult>("yuleQ", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-table", () =>
      trap<YuleQSpec, YuleQResult>("yuleQ", { name: "other", op: "configure", table: [[1, 2]] })));
    lines.push(`clean ${describe(yuleQ({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(yuleQ({ name: "main", op: "configure", table: [[10, 5], [3, 12]] })));
    const g = gate({ question: "finish yule-q?" });
    const status = yuleQ({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
