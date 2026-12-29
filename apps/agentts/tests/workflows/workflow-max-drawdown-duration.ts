// max-drawdown-duration trap test workflow (sequence 2026-12-29g slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  maxDrawdownDuration,
  type MaxDrawdownDurationResult,
  type MaxDrawdownDurationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MaxDrawdownDurationInput { mode: string; label: string }
export interface MaxDrawdownDurationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MaxDrawdownDurationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MaxDrawdownDurationInput,
): MaxDrawdownDurationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(maxDrawdownDuration({ name: "main", op: "configure", maxdurfigures: [40, 60] })));
    lines.push(describe(maxDrawdownDuration({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(maxDrawdownDuration({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(maxDrawdownDuration({ name: "main", op: "configure", maxdurfigures: [40, 60] })));
    lines.push(attempt("bad-op", () => maxDrawdownDuration({ name: "main", op: "peek" } as unknown as MaxDrawdownDurationSpec)));
    lines.push(attempt("reconfigure", () => maxDrawdownDuration({ name: "main", op: "configure", maxdurfigures: [40, 60] })));
    lines.push(attempt("query-before-configure", () => maxDrawdownDuration({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-maxdurfigures", () => maxDrawdownDuration({ name: "other", op: "configure", maxdurfigures: [] } as unknown as MaxDrawdownDurationSpec)));
    lines.push(attempt("bad-probe", () => maxDrawdownDuration({ name: "main", op: "query", probe: 0 } as unknown as MaxDrawdownDurationSpec)));
    lines.push(attempt("maxdurfigures-on-query", () => maxDrawdownDuration({ name: "main", op: "query", maxdurfigures: [40, 60], probe: 1 } as unknown as MaxDrawdownDurationSpec)));
    lines.push(attempt("secret-name", () => maxDrawdownDuration({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => maxDrawdownDuration({ name: "main", op: "status", password: "x" } as unknown as MaxDrawdownDurationSpec)));
    lines.push(attempt("unknown-field", () => maxDrawdownDuration({ name: "main", op: "status", retries: 3 } as unknown as MaxDrawdownDurationSpec)));
    lines.push(`clean ${describe(maxDrawdownDuration({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(maxDrawdownDuration({ name: "main", op: "configure", maxdurfigures: [40, 60] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MaxDrawdownDurationSpec, MaxDrawdownDurationResult>("maxDrawdownDuration", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MaxDrawdownDurationSpec, MaxDrawdownDurationResult>("maxDrawdownDuration", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-maxdurfigures", () =>
      trap<MaxDrawdownDurationSpec, MaxDrawdownDurationResult>("maxDrawdownDuration", { name: "other", op: "configure", maxdurfigures: [] })));
    lines.push(`clean ${describe(maxDrawdownDuration({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(maxDrawdownDuration({ name: "main", op: "configure", maxdurfigures: [40, 60] })));
    const g = gate({ question: "finish max-drawdown-duration?" });
    const status = maxDrawdownDuration({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
