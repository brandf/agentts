// equity-multiplier trap test workflow (sequence 2026-12-25af slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  equityMultiplier,
  type EquityMultiplierResult,
  type EquityMultiplierSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EquityMultiplierInput { mode: string; label: string }
export interface EquityMultiplierOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EquityMultiplierResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EquityMultiplierInput,
): EquityMultiplierOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(equityMultiplier({ name: "main", op: "configure", balancesheet: [250, 100, 60] })));
    lines.push(describe(equityMultiplier({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(equityMultiplier({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(equityMultiplier({ name: "main", op: "configure", balancesheet: [250, 100, 60] })));
    lines.push(attempt("bad-op", () => equityMultiplier({ name: "main", op: "peek" } as unknown as EquityMultiplierSpec)));
    lines.push(attempt("reconfigure", () => equityMultiplier({ name: "main", op: "configure", balancesheet: [250, 100, 60] })));
    lines.push(attempt("query-before-configure", () => equityMultiplier({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-balancesheet", () => equityMultiplier({ name: "other", op: "configure", balancesheet: [] } as unknown as EquityMultiplierSpec)));
    lines.push(attempt("bad-probe", () => equityMultiplier({ name: "main", op: "query", probe: 0 } as unknown as EquityMultiplierSpec)));
    lines.push(attempt("balancesheet-on-query", () => equityMultiplier({ name: "main", op: "query", balancesheet: [250, 100, 60], probe: 1 } as unknown as EquityMultiplierSpec)));
    lines.push(attempt("secret-name", () => equityMultiplier({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => equityMultiplier({ name: "main", op: "status", password: "x" } as unknown as EquityMultiplierSpec)));
    lines.push(attempt("unknown-field", () => equityMultiplier({ name: "main", op: "status", retries: 3 } as unknown as EquityMultiplierSpec)));
    lines.push(`clean ${describe(equityMultiplier({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(equityMultiplier({ name: "main", op: "configure", balancesheet: [250, 100, 60] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EquityMultiplierSpec, EquityMultiplierResult>("equityMultiplier", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EquityMultiplierSpec, EquityMultiplierResult>("equityMultiplier", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-balancesheet", () =>
      trap<EquityMultiplierSpec, EquityMultiplierResult>("equityMultiplier", { name: "other", op: "configure", balancesheet: [] })));
    lines.push(`clean ${describe(equityMultiplier({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(equityMultiplier({ name: "main", op: "configure", balancesheet: [250, 100, 60] })));
    const g = gate({ question: "finish equity-multiplier?" });
    const status = equityMultiplier({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
