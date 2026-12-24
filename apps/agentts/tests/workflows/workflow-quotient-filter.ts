// quotient-filter trap test workflow (PM
// 2026-12-24d slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  quotientFilter,
  type QuotientFilterResult,
  type QuotientFilterSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface QuotientFilterInput { mode: string; label: string }
export interface QuotientFilterOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: QuotientFilterResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: QuotientFilterInput,
): QuotientFilterOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(quotientFilter({ name: "main", op: "configure", items: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(describe(quotientFilter({ name: "main", op: "query", probe: "beta" })));
    lines.push(describe(quotientFilter({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(quotientFilter({ name: "main", op: "configure", items: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(attempt("bad-op", () => quotientFilter({ name: "main", op: "peek" } as unknown as QuotientFilterSpec)));
    lines.push(attempt("reconfigure", () => quotientFilter({ name: "main", op: "configure", items: ["aa"] })));
    lines.push(attempt("query-before-configure", () => quotientFilter({ name: "fresh", op: "query", probe: "beta" })));
    lines.push(attempt("bad-item", () => quotientFilter({ name: "other", op: "configure", items: ["9bad"] })));
    lines.push(attempt("duplicate-item", () => quotientFilter({ name: "other", op: "configure", items: ["alpha", "alpha"] })));
    lines.push(attempt("bad-probe", () => quotientFilter({ name: "main", op: "query", probe: "9bad" })));
    lines.push(attempt("items-on-query", () => quotientFilter({ name: "main", op: "query", items: ["alpha"], probe: "beta" })));
    lines.push(attempt("secret-name", () => quotientFilter({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => quotientFilter({ name: "main", op: "status", password: "x" } as unknown as QuotientFilterSpec)));
    lines.push(attempt("unknown-field", () => quotientFilter({ name: "main", op: "status", retries: 3 } as unknown as QuotientFilterSpec)));
    lines.push(`clean ${describe(quotientFilter({ name: "main", op: "query", probe: "beta" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(quotientFilter({ name: "main", op: "configure", items: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<QuotientFilterSpec, QuotientFilterResult>("quotientFilter", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<QuotientFilterSpec, QuotientFilterResult>("quotientFilter", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-probe", () =>
      trap<QuotientFilterSpec, QuotientFilterResult>("quotientFilter", { name: "main", op: "query", probe: "9bad" })));
    lines.push(`clean ${describe(quotientFilter({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(quotientFilter({ name: "main", op: "configure", items: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    const g = gate({ question: "finish quotient-filter?" });
    const status = quotientFilter({ name: "main", op: "query", probe: "beta" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
