// debt-to-ebitda trap test workflow (sequence 2026-12-25ai slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  debtToEbitda,
  type DebtToEbitdaResult,
  type DebtToEbitdaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DebtToEbitdaInput { mode: string; label: string }
export interface DebtToEbitdaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DebtToEbitdaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DebtToEbitdaInput,
): DebtToEbitdaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(debtToEbitda({ name: "main", op: "configure", debtebitdafigures: [450, 150, 50] })));
    lines.push(describe(debtToEbitda({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(debtToEbitda({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(debtToEbitda({ name: "main", op: "configure", debtebitdafigures: [450, 150, 50] })));
    lines.push(attempt("bad-op", () => debtToEbitda({ name: "main", op: "peek" } as unknown as DebtToEbitdaSpec)));
    lines.push(attempt("reconfigure", () => debtToEbitda({ name: "main", op: "configure", debtebitdafigures: [450, 150, 50] })));
    lines.push(attempt("query-before-configure", () => debtToEbitda({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-debtebitdafigures", () => debtToEbitda({ name: "other", op: "configure", debtebitdafigures: [] } as unknown as DebtToEbitdaSpec)));
    lines.push(attempt("bad-probe", () => debtToEbitda({ name: "main", op: "query", probe: 0 } as unknown as DebtToEbitdaSpec)));
    lines.push(attempt("debtebitdafigures-on-query", () => debtToEbitda({ name: "main", op: "query", debtebitdafigures: [450, 150, 50], probe: 1 } as unknown as DebtToEbitdaSpec)));
    lines.push(attempt("secret-name", () => debtToEbitda({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => debtToEbitda({ name: "main", op: "status", password: "x" } as unknown as DebtToEbitdaSpec)));
    lines.push(attempt("unknown-field", () => debtToEbitda({ name: "main", op: "status", retries: 3 } as unknown as DebtToEbitdaSpec)));
    lines.push(`clean ${describe(debtToEbitda({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(debtToEbitda({ name: "main", op: "configure", debtebitdafigures: [450, 150, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DebtToEbitdaSpec, DebtToEbitdaResult>("debtToEbitda", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DebtToEbitdaSpec, DebtToEbitdaResult>("debtToEbitda", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-debtebitdafigures", () =>
      trap<DebtToEbitdaSpec, DebtToEbitdaResult>("debtToEbitda", { name: "other", op: "configure", debtebitdafigures: [] })));
    lines.push(`clean ${describe(debtToEbitda({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(debtToEbitda({ name: "main", op: "configure", debtebitdafigures: [450, 150, 50] })));
    const g = gate({ question: "finish debt-to-ebitda?" });
    const status = debtToEbitda({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
