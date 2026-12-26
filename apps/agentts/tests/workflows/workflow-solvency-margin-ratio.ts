// solvency-margin-ratio trap test workflow (sequence 2026-12-25ap slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  solvencyMarginRatio,
  type SolvencyMarginRatioResult,
  type SolvencyMarginRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SolvencyMarginRatioInput { mode: string; label: string }
export interface SolvencyMarginRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SolvencyMarginRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SolvencyMarginRatioInput,
): SolvencyMarginRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(solvencyMarginRatio({ name: "main", op: "configure", solvencyfigures: [90, 100, 70] })));
    lines.push(describe(solvencyMarginRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(solvencyMarginRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(solvencyMarginRatio({ name: "main", op: "configure", solvencyfigures: [90, 100, 70] })));
    lines.push(attempt("bad-op", () => solvencyMarginRatio({ name: "main", op: "peek" } as unknown as SolvencyMarginRatioSpec)));
    lines.push(attempt("reconfigure", () => solvencyMarginRatio({ name: "main", op: "configure", solvencyfigures: [90, 100, 70] })));
    lines.push(attempt("query-before-configure", () => solvencyMarginRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-solvencyfigures", () => solvencyMarginRatio({ name: "other", op: "configure", solvencyfigures: [] } as unknown as SolvencyMarginRatioSpec)));
    lines.push(attempt("bad-probe", () => solvencyMarginRatio({ name: "main", op: "query", probe: 0 } as unknown as SolvencyMarginRatioSpec)));
    lines.push(attempt("solvencyfigures-on-query", () => solvencyMarginRatio({ name: "main", op: "query", solvencyfigures: [90, 100, 70], probe: 1 } as unknown as SolvencyMarginRatioSpec)));
    lines.push(attempt("secret-name", () => solvencyMarginRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => solvencyMarginRatio({ name: "main", op: "status", password: "x" } as unknown as SolvencyMarginRatioSpec)));
    lines.push(attempt("unknown-field", () => solvencyMarginRatio({ name: "main", op: "status", retries: 3 } as unknown as SolvencyMarginRatioSpec)));
    lines.push(`clean ${describe(solvencyMarginRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(solvencyMarginRatio({ name: "main", op: "configure", solvencyfigures: [90, 100, 70] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SolvencyMarginRatioSpec, SolvencyMarginRatioResult>("solvencyMarginRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SolvencyMarginRatioSpec, SolvencyMarginRatioResult>("solvencyMarginRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-solvencyfigures", () =>
      trap<SolvencyMarginRatioSpec, SolvencyMarginRatioResult>("solvencyMarginRatio", { name: "other", op: "configure", solvencyfigures: [] })));
    lines.push(`clean ${describe(solvencyMarginRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(solvencyMarginRatio({ name: "main", op: "configure", solvencyfigures: [90, 100, 70] })));
    const g = gate({ question: "finish solvency-margin-ratio?" });
    const status = solvencyMarginRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
