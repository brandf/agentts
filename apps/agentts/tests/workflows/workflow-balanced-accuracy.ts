// balanced-accuracy trap test workflow (PM 2026-12-25k slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  balancedAccuracy,
  type BalancedAccuracyResult,
  type BalancedAccuracySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BalancedAccuracyInput { mode: string; label: string }
export interface BalancedAccuracyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BalancedAccuracyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BalancedAccuracyInput,
): BalancedAccuracyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(balancedAccuracy({ name: "main", op: "configure", truepositive: 36, falsepositive: 12, falsenegative: 24, truenegative: 28 })));
    lines.push(describe(balancedAccuracy({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(balancedAccuracy({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(balancedAccuracy({ name: "main", op: "configure", truepositive: 36, falsepositive: 12, falsenegative: 24, truenegative: 28 })));
    lines.push(attempt("bad-op", () => balancedAccuracy({ name: "main", op: "peek" } as unknown as BalancedAccuracySpec)));
    lines.push(attempt("reconfigure", () => balancedAccuracy({ name: "main", op: "configure", truepositive: 36, falsepositive: 12, falsenegative: 24, truenegative: 28 })));
    lines.push(attempt("query-before-configure", () => balancedAccuracy({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-truepositive", () => balancedAccuracy({ name: "other", op: "configure", truepositive: 0, falsepositive: 12, falsenegative: 24, truenegative: 28 } as unknown as BalancedAccuracySpec)));
    lines.push(attempt("bad-falsepositive", () => balancedAccuracy({ name: "other", op: "configure", truepositive: 36, falsepositive: -1, falsenegative: 24, truenegative: 28 } as unknown as BalancedAccuracySpec)));
    lines.push(attempt("bad-falsenegative", () => balancedAccuracy({ name: "other", op: "configure", truepositive: 36, falsepositive: 12, falsenegative: -1, truenegative: 28 } as unknown as BalancedAccuracySpec)));
    lines.push(attempt("bad-truenegative", () => balancedAccuracy({ name: "other", op: "configure", truepositive: 36, falsepositive: 12, falsenegative: 24, truenegative: 0 } as unknown as BalancedAccuracySpec)));
    lines.push(attempt("bad-probe", () => balancedAccuracy({ name: "main", op: "query", probe: 0 } as unknown as BalancedAccuracySpec)));
    lines.push(attempt("truepositive-on-query", () => balancedAccuracy({ name: "main", op: "query", truepositive: 36, probe: 1 } as unknown as BalancedAccuracySpec)));
    lines.push(attempt("secret-name", () => balancedAccuracy({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => balancedAccuracy({ name: "main", op: "status", password: "x" } as unknown as BalancedAccuracySpec)));
    lines.push(attempt("unknown-field", () => balancedAccuracy({ name: "main", op: "status", retries: 3 } as unknown as BalancedAccuracySpec)));
    lines.push(`clean ${describe(balancedAccuracy({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(balancedAccuracy({ name: "main", op: "configure", truepositive: 36, falsepositive: 12, falsenegative: 24, truenegative: 28 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BalancedAccuracySpec, BalancedAccuracyResult>("balancedAccuracy", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BalancedAccuracySpec, BalancedAccuracyResult>("balancedAccuracy", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-truenegative", () =>
      trap<BalancedAccuracySpec, BalancedAccuracyResult>("balancedAccuracy", { name: "other", op: "configure", truepositive: 36, falsepositive: 12, falsenegative: 24, truenegative: 0 })));
    lines.push(`clean ${describe(balancedAccuracy({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(balancedAccuracy({ name: "main", op: "configure", truepositive: 36, falsepositive: 12, falsenegative: 24, truenegative: 28 })));
    const g = gate({ question: "finish balanced-accuracy?" });
    const status = balancedAccuracy({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
