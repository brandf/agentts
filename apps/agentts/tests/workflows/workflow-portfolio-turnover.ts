// portfolio-turnover trap test workflow (sequence 2026-12-25ad slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  portfolioTurnover,
  type PortfolioTurnoverResult,
  type PortfolioTurnoverSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PortfolioTurnoverInput { mode: string; label: string }
export interface PortfolioTurnoverOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PortfolioTurnoverResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PortfolioTurnoverInput,
): PortfolioTurnoverOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(portfolioTurnover({ name: "main", op: "configure", tradedassets: [60, 100, 20] })));
    lines.push(describe(portfolioTurnover({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(portfolioTurnover({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(portfolioTurnover({ name: "main", op: "configure", tradedassets: [60, 100, 20] })));
    lines.push(attempt("bad-op", () => portfolioTurnover({ name: "main", op: "peek" } as unknown as PortfolioTurnoverSpec)));
    lines.push(attempt("reconfigure", () => portfolioTurnover({ name: "main", op: "configure", tradedassets: [60, 100, 20] })));
    lines.push(attempt("query-before-configure", () => portfolioTurnover({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-tradedassets", () => portfolioTurnover({ name: "other", op: "configure", tradedassets: [] } as unknown as PortfolioTurnoverSpec)));
    lines.push(attempt("bad-probe", () => portfolioTurnover({ name: "main", op: "query", probe: 0 } as unknown as PortfolioTurnoverSpec)));
    lines.push(attempt("tradedassets-on-query", () => portfolioTurnover({ name: "main", op: "query", tradedassets: [60, 100, 20], probe: 1 } as unknown as PortfolioTurnoverSpec)));
    lines.push(attempt("secret-name", () => portfolioTurnover({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => portfolioTurnover({ name: "main", op: "status", password: "x" } as unknown as PortfolioTurnoverSpec)));
    lines.push(attempt("unknown-field", () => portfolioTurnover({ name: "main", op: "status", retries: 3 } as unknown as PortfolioTurnoverSpec)));
    lines.push(`clean ${describe(portfolioTurnover({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(portfolioTurnover({ name: "main", op: "configure", tradedassets: [60, 100, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PortfolioTurnoverSpec, PortfolioTurnoverResult>("portfolioTurnover", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PortfolioTurnoverSpec, PortfolioTurnoverResult>("portfolioTurnover", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-tradedassets", () =>
      trap<PortfolioTurnoverSpec, PortfolioTurnoverResult>("portfolioTurnover", { name: "other", op: "configure", tradedassets: [] })));
    lines.push(`clean ${describe(portfolioTurnover({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(portfolioTurnover({ name: "main", op: "configure", tradedassets: [60, 100, 20] })));
    const g = gate({ question: "finish portfolio-turnover?" });
    const status = portfolioTurnover({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
