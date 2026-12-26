// debt-ratio trap test workflow (sequence 2026-12-25ae slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  debtRatio,
  type DebtRatioResult,
  type DebtRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DebtRatioInput { mode: string; label: string }
export interface DebtRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DebtRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DebtRatioInput,
): DebtRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(debtRatio({ name: "main", op: "configure", leveragestructure: [150, 250, 100] })));
    lines.push(describe(debtRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(debtRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(debtRatio({ name: "main", op: "configure", leveragestructure: [150, 250, 100] })));
    lines.push(attempt("bad-op", () => debtRatio({ name: "main", op: "peek" } as unknown as DebtRatioSpec)));
    lines.push(attempt("reconfigure", () => debtRatio({ name: "main", op: "configure", leveragestructure: [150, 250, 100] })));
    lines.push(attempt("query-before-configure", () => debtRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-leveragestructure", () => debtRatio({ name: "other", op: "configure", leveragestructure: [] } as unknown as DebtRatioSpec)));
    lines.push(attempt("bad-probe", () => debtRatio({ name: "main", op: "query", probe: 0 } as unknown as DebtRatioSpec)));
    lines.push(attempt("leveragestructure-on-query", () => debtRatio({ name: "main", op: "query", leveragestructure: [150, 250, 100], probe: 1 } as unknown as DebtRatioSpec)));
    lines.push(attempt("secret-name", () => debtRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => debtRatio({ name: "main", op: "status", password: "x" } as unknown as DebtRatioSpec)));
    lines.push(attempt("unknown-field", () => debtRatio({ name: "main", op: "status", retries: 3 } as unknown as DebtRatioSpec)));
    lines.push(`clean ${describe(debtRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(debtRatio({ name: "main", op: "configure", leveragestructure: [150, 250, 100] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DebtRatioSpec, DebtRatioResult>("debtRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DebtRatioSpec, DebtRatioResult>("debtRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-leveragestructure", () =>
      trap<DebtRatioSpec, DebtRatioResult>("debtRatio", { name: "other", op: "configure", leveragestructure: [] })));
    lines.push(`clean ${describe(debtRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(debtRatio({ name: "main", op: "configure", leveragestructure: [150, 250, 100] })));
    const g = gate({ question: "finish debt-ratio?" });
    const status = debtRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
