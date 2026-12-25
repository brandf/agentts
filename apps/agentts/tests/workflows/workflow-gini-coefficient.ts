// gini-coefficient trap test workflow (PM 2026-12-25b slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  giniCoefficient,
  type GiniCoefficientResult,
  type GiniCoefficientSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GiniCoefficientInput { mode: string; label: string }
export interface GiniCoefficientOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GiniCoefficientResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GiniCoefficientInput,
): GiniCoefficientOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(giniCoefficient({ name: "main", op: "configure", incomes: [10, 20, 30, 40] })));
    lines.push(describe(giniCoefficient({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(giniCoefficient({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(giniCoefficient({ name: "main", op: "configure", incomes: [10, 20, 30, 40] })));
    lines.push(attempt("bad-op", () => giniCoefficient({ name: "main", op: "peek" } as unknown as GiniCoefficientSpec)));
    lines.push(attempt("reconfigure", () => giniCoefficient({ name: "main", op: "configure", incomes: [10, 20, 30, 40] })));
    lines.push(attempt("query-before-configure", () => giniCoefficient({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-incomes", () => giniCoefficient({ name: "other", op: "configure", incomes: [10] } as unknown as GiniCoefficientSpec)));
    lines.push(attempt("bad-probe", () => giniCoefficient({ name: "main", op: "query", probe: 0 } as unknown as GiniCoefficientSpec)));
    lines.push(attempt("incomes-on-query", () => giniCoefficient({ name: "main", op: "query", incomes: [10, 20, 30, 40], probe: 1 } as unknown as GiniCoefficientSpec)));
    lines.push(attempt("secret-name", () => giniCoefficient({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => giniCoefficient({ name: "main", op: "status", password: "x" } as unknown as GiniCoefficientSpec)));
    lines.push(attempt("unknown-field", () => giniCoefficient({ name: "main", op: "status", retries: 3 } as unknown as GiniCoefficientSpec)));
    lines.push(`clean ${describe(giniCoefficient({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(giniCoefficient({ name: "main", op: "configure", incomes: [10, 20, 30, 40] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GiniCoefficientSpec, GiniCoefficientResult>("giniCoefficient", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GiniCoefficientSpec, GiniCoefficientResult>("giniCoefficient", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-incomes", () =>
      trap<GiniCoefficientSpec, GiniCoefficientResult>("giniCoefficient", { name: "other", op: "configure", incomes: [10] })));
    lines.push(`clean ${describe(giniCoefficient({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(giniCoefficient({ name: "main", op: "configure", incomes: [10, 20, 30, 40] })));
    const g = gate({ question: "finish gini-coefficient?" });
    const status = giniCoefficient({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
