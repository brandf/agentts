// gross-margin trap test workflow (sequence 2026-12-25ae slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  grossMargin,
  type GrossMarginResult,
  type GrossMarginSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GrossMarginInput { mode: string; label: string }
export interface GrossMarginOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GrossMarginResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GrossMarginInput,
): GrossMarginOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(grossMargin({ name: "main", op: "configure", salesfigures: [200, 120, 30] })));
    lines.push(describe(grossMargin({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(grossMargin({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(grossMargin({ name: "main", op: "configure", salesfigures: [200, 120, 30] })));
    lines.push(attempt("bad-op", () => grossMargin({ name: "main", op: "peek" } as unknown as GrossMarginSpec)));
    lines.push(attempt("reconfigure", () => grossMargin({ name: "main", op: "configure", salesfigures: [200, 120, 30] })));
    lines.push(attempt("query-before-configure", () => grossMargin({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-salesfigures", () => grossMargin({ name: "other", op: "configure", salesfigures: [] } as unknown as GrossMarginSpec)));
    lines.push(attempt("bad-probe", () => grossMargin({ name: "main", op: "query", probe: 0 } as unknown as GrossMarginSpec)));
    lines.push(attempt("salesfigures-on-query", () => grossMargin({ name: "main", op: "query", salesfigures: [200, 120, 30], probe: 1 } as unknown as GrossMarginSpec)));
    lines.push(attempt("secret-name", () => grossMargin({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => grossMargin({ name: "main", op: "status", password: "x" } as unknown as GrossMarginSpec)));
    lines.push(attempt("unknown-field", () => grossMargin({ name: "main", op: "status", retries: 3 } as unknown as GrossMarginSpec)));
    lines.push(`clean ${describe(grossMargin({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(grossMargin({ name: "main", op: "configure", salesfigures: [200, 120, 30] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GrossMarginSpec, GrossMarginResult>("grossMargin", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GrossMarginSpec, GrossMarginResult>("grossMargin", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-salesfigures", () =>
      trap<GrossMarginSpec, GrossMarginResult>("grossMargin", { name: "other", op: "configure", salesfigures: [] })));
    lines.push(`clean ${describe(grossMargin({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(grossMargin({ name: "main", op: "configure", salesfigures: [200, 120, 30] })));
    const g = gate({ question: "finish gross-margin?" });
    const status = grossMargin({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
