// free-cash-flow-yield trap test workflow (sequence 2026-12-25ag slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  freeCashFlowYield,
  type FreeCashFlowYieldResult,
  type FreeCashFlowYieldSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FreeCashFlowYieldInput { mode: string; label: string }
export interface FreeCashFlowYieldOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FreeCashFlowYieldResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FreeCashFlowYieldInput,
): FreeCashFlowYieldOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(freeCashFlowYield({ name: "main", op: "configure", cashflowfigures: [16, 160, 8] })));
    lines.push(describe(freeCashFlowYield({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(freeCashFlowYield({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(freeCashFlowYield({ name: "main", op: "configure", cashflowfigures: [16, 160, 8] })));
    lines.push(attempt("bad-op", () => freeCashFlowYield({ name: "main", op: "peek" } as unknown as FreeCashFlowYieldSpec)));
    lines.push(attempt("reconfigure", () => freeCashFlowYield({ name: "main", op: "configure", cashflowfigures: [16, 160, 8] })));
    lines.push(attempt("query-before-configure", () => freeCashFlowYield({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cashflowfigures", () => freeCashFlowYield({ name: "other", op: "configure", cashflowfigures: [] } as unknown as FreeCashFlowYieldSpec)));
    lines.push(attempt("bad-probe", () => freeCashFlowYield({ name: "main", op: "query", probe: 0 } as unknown as FreeCashFlowYieldSpec)));
    lines.push(attempt("cashflowfigures-on-query", () => freeCashFlowYield({ name: "main", op: "query", cashflowfigures: [16, 160, 8], probe: 1 } as unknown as FreeCashFlowYieldSpec)));
    lines.push(attempt("secret-name", () => freeCashFlowYield({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => freeCashFlowYield({ name: "main", op: "status", password: "x" } as unknown as FreeCashFlowYieldSpec)));
    lines.push(attempt("unknown-field", () => freeCashFlowYield({ name: "main", op: "status", retries: 3 } as unknown as FreeCashFlowYieldSpec)));
    lines.push(`clean ${describe(freeCashFlowYield({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(freeCashFlowYield({ name: "main", op: "configure", cashflowfigures: [16, 160, 8] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FreeCashFlowYieldSpec, FreeCashFlowYieldResult>("freeCashFlowYield", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FreeCashFlowYieldSpec, FreeCashFlowYieldResult>("freeCashFlowYield", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cashflowfigures", () =>
      trap<FreeCashFlowYieldSpec, FreeCashFlowYieldResult>("freeCashFlowYield", { name: "other", op: "configure", cashflowfigures: [] })));
    lines.push(`clean ${describe(freeCashFlowYield({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(freeCashFlowYield({ name: "main", op: "configure", cashflowfigures: [16, 160, 8] })));
    const g = gate({ question: "finish free-cash-flow-yield?" });
    const status = freeCashFlowYield({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
