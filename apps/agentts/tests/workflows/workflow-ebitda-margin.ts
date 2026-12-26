// ebitda-margin trap test workflow (sequence 2026-12-25ah slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  ebitdaMargin,
  type EbitdaMarginResult,
  type EbitdaMarginSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EbitdaMarginInput { mode: string; label: string }
export interface EbitdaMarginOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EbitdaMarginResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EbitdaMarginInput,
): EbitdaMarginOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ebitdaMargin({ name: "main", op: "configure", ebitdafigures: [60, 200, 15] })));
    lines.push(describe(ebitdaMargin({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(ebitdaMargin({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ebitdaMargin({ name: "main", op: "configure", ebitdafigures: [60, 200, 15] })));
    lines.push(attempt("bad-op", () => ebitdaMargin({ name: "main", op: "peek" } as unknown as EbitdaMarginSpec)));
    lines.push(attempt("reconfigure", () => ebitdaMargin({ name: "main", op: "configure", ebitdafigures: [60, 200, 15] })));
    lines.push(attempt("query-before-configure", () => ebitdaMargin({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-ebitdafigures", () => ebitdaMargin({ name: "other", op: "configure", ebitdafigures: [] } as unknown as EbitdaMarginSpec)));
    lines.push(attempt("bad-probe", () => ebitdaMargin({ name: "main", op: "query", probe: 0 } as unknown as EbitdaMarginSpec)));
    lines.push(attempt("ebitdafigures-on-query", () => ebitdaMargin({ name: "main", op: "query", ebitdafigures: [60, 200, 15], probe: 1 } as unknown as EbitdaMarginSpec)));
    lines.push(attempt("secret-name", () => ebitdaMargin({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ebitdaMargin({ name: "main", op: "status", password: "x" } as unknown as EbitdaMarginSpec)));
    lines.push(attempt("unknown-field", () => ebitdaMargin({ name: "main", op: "status", retries: 3 } as unknown as EbitdaMarginSpec)));
    lines.push(`clean ${describe(ebitdaMargin({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ebitdaMargin({ name: "main", op: "configure", ebitdafigures: [60, 200, 15] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EbitdaMarginSpec, EbitdaMarginResult>("ebitdaMargin", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EbitdaMarginSpec, EbitdaMarginResult>("ebitdaMargin", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-ebitdafigures", () =>
      trap<EbitdaMarginSpec, EbitdaMarginResult>("ebitdaMargin", { name: "other", op: "configure", ebitdafigures: [] })));
    lines.push(`clean ${describe(ebitdaMargin({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ebitdaMargin({ name: "main", op: "configure", ebitdafigures: [60, 200, 15] })));
    const g = gate({ question: "finish ebitda-margin?" });
    const status = ebitdaMargin({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
