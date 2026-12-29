// expected-shortfall-drawdown trap test workflow (sequence 2026-12-29g slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  expectedShortfallDrawdown,
  type ExpectedShortfallDrawdownResult,
  type ExpectedShortfallDrawdownSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExpectedShortfallDrawdownInput { mode: string; label: string }
export interface ExpectedShortfallDrawdownOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExpectedShortfallDrawdownResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExpectedShortfallDrawdownInput,
): ExpectedShortfallDrawdownOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(expectedShortfallDrawdown({ name: "main", op: "configure", esdrawfigures: [0.72, 4] })));
    lines.push(describe(expectedShortfallDrawdown({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(expectedShortfallDrawdown({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(expectedShortfallDrawdown({ name: "main", op: "configure", esdrawfigures: [0.72, 4] })));
    lines.push(attempt("bad-op", () => expectedShortfallDrawdown({ name: "main", op: "peek" } as unknown as ExpectedShortfallDrawdownSpec)));
    lines.push(attempt("reconfigure", () => expectedShortfallDrawdown({ name: "main", op: "configure", esdrawfigures: [0.72, 4] })));
    lines.push(attempt("query-before-configure", () => expectedShortfallDrawdown({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-esdrawfigures", () => expectedShortfallDrawdown({ name: "other", op: "configure", esdrawfigures: [] } as unknown as ExpectedShortfallDrawdownSpec)));
    lines.push(attempt("bad-probe", () => expectedShortfallDrawdown({ name: "main", op: "query", probe: 0 } as unknown as ExpectedShortfallDrawdownSpec)));
    lines.push(attempt("esdrawfigures-on-query", () => expectedShortfallDrawdown({ name: "main", op: "query", esdrawfigures: [0.72, 4], probe: 1 } as unknown as ExpectedShortfallDrawdownSpec)));
    lines.push(attempt("secret-name", () => expectedShortfallDrawdown({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => expectedShortfallDrawdown({ name: "main", op: "status", password: "x" } as unknown as ExpectedShortfallDrawdownSpec)));
    lines.push(attempt("unknown-field", () => expectedShortfallDrawdown({ name: "main", op: "status", retries: 3 } as unknown as ExpectedShortfallDrawdownSpec)));
    lines.push(`clean ${describe(expectedShortfallDrawdown({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(expectedShortfallDrawdown({ name: "main", op: "configure", esdrawfigures: [0.72, 4] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExpectedShortfallDrawdownSpec, ExpectedShortfallDrawdownResult>("expectedShortfallDrawdown", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExpectedShortfallDrawdownSpec, ExpectedShortfallDrawdownResult>("expectedShortfallDrawdown", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-esdrawfigures", () =>
      trap<ExpectedShortfallDrawdownSpec, ExpectedShortfallDrawdownResult>("expectedShortfallDrawdown", { name: "other", op: "configure", esdrawfigures: [] })));
    lines.push(`clean ${describe(expectedShortfallDrawdown({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(expectedShortfallDrawdown({ name: "main", op: "configure", esdrawfigures: [0.72, 4] })));
    const g = gate({ question: "finish expected-shortfall-drawdown?" });
    const status = expectedShortfallDrawdown({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
