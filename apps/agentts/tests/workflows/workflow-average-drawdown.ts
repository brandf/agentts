// average-drawdown trap test workflow (sequence 2026-12-29g slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  averageDrawdown,
  type AverageDrawdownResult,
  type AverageDrawdownSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AverageDrawdownInput { mode: string; label: string }
export interface AverageDrawdownOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AverageDrawdownResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AverageDrawdownInput,
): AverageDrawdownOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(averageDrawdown({ name: "main", op: "configure", avgdrawfigures: [0.36, 3] })));
    lines.push(describe(averageDrawdown({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(averageDrawdown({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(averageDrawdown({ name: "main", op: "configure", avgdrawfigures: [0.36, 3] })));
    lines.push(attempt("bad-op", () => averageDrawdown({ name: "main", op: "peek" } as unknown as AverageDrawdownSpec)));
    lines.push(attempt("reconfigure", () => averageDrawdown({ name: "main", op: "configure", avgdrawfigures: [0.36, 3] })));
    lines.push(attempt("query-before-configure", () => averageDrawdown({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-avgdrawfigures", () => averageDrawdown({ name: "other", op: "configure", avgdrawfigures: [] } as unknown as AverageDrawdownSpec)));
    lines.push(attempt("bad-probe", () => averageDrawdown({ name: "main", op: "query", probe: 0 } as unknown as AverageDrawdownSpec)));
    lines.push(attempt("avgdrawfigures-on-query", () => averageDrawdown({ name: "main", op: "query", avgdrawfigures: [0.36, 3], probe: 1 } as unknown as AverageDrawdownSpec)));
    lines.push(attempt("secret-name", () => averageDrawdown({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => averageDrawdown({ name: "main", op: "status", password: "x" } as unknown as AverageDrawdownSpec)));
    lines.push(attempt("unknown-field", () => averageDrawdown({ name: "main", op: "status", retries: 3 } as unknown as AverageDrawdownSpec)));
    lines.push(`clean ${describe(averageDrawdown({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(averageDrawdown({ name: "main", op: "configure", avgdrawfigures: [0.36, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AverageDrawdownSpec, AverageDrawdownResult>("averageDrawdown", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AverageDrawdownSpec, AverageDrawdownResult>("averageDrawdown", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-avgdrawfigures", () =>
      trap<AverageDrawdownSpec, AverageDrawdownResult>("averageDrawdown", { name: "other", op: "configure", avgdrawfigures: [] })));
    lines.push(`clean ${describe(averageDrawdown({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(averageDrawdown({ name: "main", op: "configure", avgdrawfigures: [0.36, 3] })));
    const g = gate({ question: "finish average-drawdown?" });
    const status = averageDrawdown({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
