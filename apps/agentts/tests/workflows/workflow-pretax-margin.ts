// pretax-margin trap test workflow (sequence 2026-12-25ah slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pretaxMargin,
  type PretaxMarginResult,
  type PretaxMarginSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PretaxMarginInput { mode: string; label: string }
export interface PretaxMarginOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PretaxMarginResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PretaxMarginInput,
): PretaxMarginOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pretaxMargin({ name: "main", op: "configure", pretaxfigures: [40, 200, 10] })));
    lines.push(describe(pretaxMargin({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(pretaxMargin({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pretaxMargin({ name: "main", op: "configure", pretaxfigures: [40, 200, 10] })));
    lines.push(attempt("bad-op", () => pretaxMargin({ name: "main", op: "peek" } as unknown as PretaxMarginSpec)));
    lines.push(attempt("reconfigure", () => pretaxMargin({ name: "main", op: "configure", pretaxfigures: [40, 200, 10] })));
    lines.push(attempt("query-before-configure", () => pretaxMargin({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pretaxfigures", () => pretaxMargin({ name: "other", op: "configure", pretaxfigures: [] } as unknown as PretaxMarginSpec)));
    lines.push(attempt("bad-probe", () => pretaxMargin({ name: "main", op: "query", probe: 0 } as unknown as PretaxMarginSpec)));
    lines.push(attempt("pretaxfigures-on-query", () => pretaxMargin({ name: "main", op: "query", pretaxfigures: [40, 200, 10], probe: 1 } as unknown as PretaxMarginSpec)));
    lines.push(attempt("secret-name", () => pretaxMargin({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pretaxMargin({ name: "main", op: "status", password: "x" } as unknown as PretaxMarginSpec)));
    lines.push(attempt("unknown-field", () => pretaxMargin({ name: "main", op: "status", retries: 3 } as unknown as PretaxMarginSpec)));
    lines.push(`clean ${describe(pretaxMargin({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pretaxMargin({ name: "main", op: "configure", pretaxfigures: [40, 200, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PretaxMarginSpec, PretaxMarginResult>("pretaxMargin", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PretaxMarginSpec, PretaxMarginResult>("pretaxMargin", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-pretaxfigures", () =>
      trap<PretaxMarginSpec, PretaxMarginResult>("pretaxMargin", { name: "other", op: "configure", pretaxfigures: [] })));
    lines.push(`clean ${describe(pretaxMargin({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pretaxMargin({ name: "main", op: "configure", pretaxfigures: [40, 200, 10] })));
    const g = gate({ question: "finish pretax-margin?" });
    const status = pretaxMargin({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
