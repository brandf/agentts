// debt-to-capital trap test workflow (sequence 2026-12-25aj slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  debtToCapital,
  type DebtToCapitalResult,
  type DebtToCapitalSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DebtToCapitalInput { mode: string; label: string }
export interface DebtToCapitalOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DebtToCapitalResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DebtToCapitalInput,
): DebtToCapitalOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(debtToCapital({ name: "main", op: "configure", debtcapitalfigures: [400, 600, 100] })));
    lines.push(describe(debtToCapital({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(debtToCapital({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(debtToCapital({ name: "main", op: "configure", debtcapitalfigures: [400, 600, 100] })));
    lines.push(attempt("bad-op", () => debtToCapital({ name: "main", op: "peek" } as unknown as DebtToCapitalSpec)));
    lines.push(attempt("reconfigure", () => debtToCapital({ name: "main", op: "configure", debtcapitalfigures: [400, 600, 100] })));
    lines.push(attempt("query-before-configure", () => debtToCapital({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-debtcapitalfigures", () => debtToCapital({ name: "other", op: "configure", debtcapitalfigures: [] } as unknown as DebtToCapitalSpec)));
    lines.push(attempt("bad-probe", () => debtToCapital({ name: "main", op: "query", probe: 0 } as unknown as DebtToCapitalSpec)));
    lines.push(attempt("debtcapitalfigures-on-query", () => debtToCapital({ name: "main", op: "query", debtcapitalfigures: [400, 600, 100], probe: 1 } as unknown as DebtToCapitalSpec)));
    lines.push(attempt("secret-name", () => debtToCapital({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => debtToCapital({ name: "main", op: "status", password: "x" } as unknown as DebtToCapitalSpec)));
    lines.push(attempt("unknown-field", () => debtToCapital({ name: "main", op: "status", retries: 3 } as unknown as DebtToCapitalSpec)));
    lines.push(`clean ${describe(debtToCapital({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(debtToCapital({ name: "main", op: "configure", debtcapitalfigures: [400, 600, 100] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DebtToCapitalSpec, DebtToCapitalResult>("debtToCapital", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DebtToCapitalSpec, DebtToCapitalResult>("debtToCapital", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-debtcapitalfigures", () =>
      trap<DebtToCapitalSpec, DebtToCapitalResult>("debtToCapital", { name: "other", op: "configure", debtcapitalfigures: [] })));
    lines.push(`clean ${describe(debtToCapital({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(debtToCapital({ name: "main", op: "configure", debtcapitalfigures: [400, 600, 100] })));
    const g = gate({ question: "finish debt-to-capital?" });
    const status = debtToCapital({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
