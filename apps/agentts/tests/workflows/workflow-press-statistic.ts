// press-statistic trap test workflow (PM 2026-12-25b slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pressStatistic,
  type PressStatisticResult,
  type PressStatisticSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PressStatisticInput { mode: string; label: string }
export interface PressStatisticOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PressStatisticResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PressStatisticInput,
): PressStatisticOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pressStatistic({ name: "main", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5] })));
    lines.push(describe(pressStatistic({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(pressStatistic({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pressStatistic({ name: "main", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5] })));
    lines.push(attempt("bad-op", () => pressStatistic({ name: "main", op: "peek" } as unknown as PressStatisticSpec)));
    lines.push(attempt("reconfigure", () => pressStatistic({ name: "main", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5] })));
    lines.push(attempt("query-before-configure", () => pressStatistic({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-residuals", () => pressStatistic({ name: "other", op: "configure", residuals: [1, -2], leverages: [0.1, 0.2, 0.5] } as unknown as PressStatisticSpec)));
    lines.push(attempt("bad-leverages", () => pressStatistic({ name: "other", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2] } as unknown as PressStatisticSpec)));
    lines.push(attempt("bad-probe", () => pressStatistic({ name: "main", op: "query", probe: 0 } as unknown as PressStatisticSpec)));
    lines.push(attempt("residuals-on-query", () => pressStatistic({ name: "main", op: "query", residuals: [1, -2, 3], probe: 1 } as unknown as PressStatisticSpec)));
    lines.push(attempt("secret-name", () => pressStatistic({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pressStatistic({ name: "main", op: "status", password: "x" } as unknown as PressStatisticSpec)));
    lines.push(attempt("unknown-field", () => pressStatistic({ name: "main", op: "status", retries: 3 } as unknown as PressStatisticSpec)));
    lines.push(`clean ${describe(pressStatistic({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pressStatistic({ name: "main", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PressStatisticSpec, PressStatisticResult>("pressStatistic", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PressStatisticSpec, PressStatisticResult>("pressStatistic", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-leverages", () =>
      trap<PressStatisticSpec, PressStatisticResult>("pressStatistic", { name: "other", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2] })));
    lines.push(`clean ${describe(pressStatistic({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pressStatistic({ name: "main", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5] })));
    const g = gate({ question: "finish press-statistic?" });
    const status = pressStatistic({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
