// cramers-v trap test workflow (PM 2026-12-24y slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cramersV,
  type CramersVResult,
  type CramersVSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CramersVInput { mode: string; label: string }
export interface CramersVOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CramersVResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CramersVInput,
): CramersVOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cramersV({ name: "main", op: "configure", table: [[10, 5, 5], [3, 12, 5]] })));
    lines.push(describe(cramersV({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cramersV({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cramersV({ name: "main", op: "configure", table: [[10, 5, 5], [3, 12, 5]] })));
    lines.push(attempt("bad-op", () => cramersV({ name: "main", op: "peek" } as unknown as CramersVSpec)));
    lines.push(attempt("reconfigure", () => cramersV({ name: "main", op: "configure", table: [[10, 5, 5], [3, 12, 5]] })));
    lines.push(attempt("query-before-configure", () => cramersV({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-table", () => cramersV({ name: "other", op: "configure", table: [[1, 2]] } as unknown as CramersVSpec)));
    lines.push(attempt("bad-probe", () => cramersV({ name: "main", op: "query", probe: 0 } as unknown as CramersVSpec)));
    lines.push(attempt("table-on-query", () => cramersV({ name: "main", op: "query", table: [[10, 5, 5], [3, 12, 5]], probe: 1 } as unknown as CramersVSpec)));
    lines.push(attempt("secret-name", () => cramersV({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cramersV({ name: "main", op: "status", password: "x" } as unknown as CramersVSpec)));
    lines.push(attempt("unknown-field", () => cramersV({ name: "main", op: "status", retries: 3 } as unknown as CramersVSpec)));
    lines.push(`clean ${describe(cramersV({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cramersV({ name: "main", op: "configure", table: [[10, 5, 5], [3, 12, 5]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CramersVSpec, CramersVResult>("cramersV", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CramersVSpec, CramersVResult>("cramersV", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-table", () =>
      trap<CramersVSpec, CramersVResult>("cramersV", { name: "other", op: "configure", table: [[1, 2]] })));
    lines.push(`clean ${describe(cramersV({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cramersV({ name: "main", op: "configure", table: [[10, 5, 5], [3, 12, 5]] })));
    const g = gate({ question: "finish cramers-v?" });
    const status = cramersV({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
