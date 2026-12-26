// current-ratio trap test workflow (sequence 2026-12-25ad slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  currentRatio,
  type CurrentRatioResult,
  type CurrentRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CurrentRatioInput { mode: string; label: string }
export interface CurrentRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CurrentRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CurrentRatioInput,
): CurrentRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(currentRatio({ name: "main", op: "configure", balancesheet: [240, 120, 60] })));
    lines.push(describe(currentRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(currentRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(currentRatio({ name: "main", op: "configure", balancesheet: [240, 120, 60] })));
    lines.push(attempt("bad-op", () => currentRatio({ name: "main", op: "peek" } as unknown as CurrentRatioSpec)));
    lines.push(attempt("reconfigure", () => currentRatio({ name: "main", op: "configure", balancesheet: [240, 120, 60] })));
    lines.push(attempt("query-before-configure", () => currentRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-balancesheet", () => currentRatio({ name: "other", op: "configure", balancesheet: [] } as unknown as CurrentRatioSpec)));
    lines.push(attempt("bad-probe", () => currentRatio({ name: "main", op: "query", probe: 0 } as unknown as CurrentRatioSpec)));
    lines.push(attempt("balancesheet-on-query", () => currentRatio({ name: "main", op: "query", balancesheet: [240, 120, 60], probe: 1 } as unknown as CurrentRatioSpec)));
    lines.push(attempt("secret-name", () => currentRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => currentRatio({ name: "main", op: "status", password: "x" } as unknown as CurrentRatioSpec)));
    lines.push(attempt("unknown-field", () => currentRatio({ name: "main", op: "status", retries: 3 } as unknown as CurrentRatioSpec)));
    lines.push(`clean ${describe(currentRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(currentRatio({ name: "main", op: "configure", balancesheet: [240, 120, 60] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CurrentRatioSpec, CurrentRatioResult>("currentRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CurrentRatioSpec, CurrentRatioResult>("currentRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-balancesheet", () =>
      trap<CurrentRatioSpec, CurrentRatioResult>("currentRatio", { name: "other", op: "configure", balancesheet: [] })));
    lines.push(`clean ${describe(currentRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(currentRatio({ name: "main", op: "configure", balancesheet: [240, 120, 60] })));
    const g = gate({ question: "finish current-ratio?" });
    const status = currentRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
