// probabilistic-sharpe-ratio trap test workflow (sequence 2026-12-29b slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  probabilisticSharpeRatio,
  type ProbabilisticSharpeRatioResult,
  type ProbabilisticSharpeRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ProbabilisticSharpeRatioInput { mode: string; label: string }
export interface ProbabilisticSharpeRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ProbabilisticSharpeRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ProbabilisticSharpeRatioInput,
): ProbabilisticSharpeRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(probabilisticSharpeRatio({ name: "main", op: "configure", psrfigures: [1, 0.5, 5, 1, 5] })));
    lines.push(describe(probabilisticSharpeRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(probabilisticSharpeRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(probabilisticSharpeRatio({ name: "main", op: "configure", psrfigures: [1, 0.5, 5, 1, 5] })));
    lines.push(attempt("bad-op", () => probabilisticSharpeRatio({ name: "main", op: "peek" } as unknown as ProbabilisticSharpeRatioSpec)));
    lines.push(attempt("reconfigure", () => probabilisticSharpeRatio({ name: "main", op: "configure", psrfigures: [1, 0.5, 5, 1, 5] })));
    lines.push(attempt("query-before-configure", () => probabilisticSharpeRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-psrfigures", () => probabilisticSharpeRatio({ name: "other", op: "configure", psrfigures: [] } as unknown as ProbabilisticSharpeRatioSpec)));
    lines.push(attempt("bad-probe", () => probabilisticSharpeRatio({ name: "main", op: "query", probe: 0 } as unknown as ProbabilisticSharpeRatioSpec)));
    lines.push(attempt("psrfigures-on-query", () => probabilisticSharpeRatio({ name: "main", op: "query", psrfigures: [1, 0.5, 5, 1, 5], probe: 1 } as unknown as ProbabilisticSharpeRatioSpec)));
    lines.push(attempt("secret-name", () => probabilisticSharpeRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => probabilisticSharpeRatio({ name: "main", op: "status", password: "x" } as unknown as ProbabilisticSharpeRatioSpec)));
    lines.push(attempt("unknown-field", () => probabilisticSharpeRatio({ name: "main", op: "status", retries: 3 } as unknown as ProbabilisticSharpeRatioSpec)));
    lines.push(`clean ${describe(probabilisticSharpeRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(probabilisticSharpeRatio({ name: "main", op: "configure", psrfigures: [1, 0.5, 5, 1, 5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ProbabilisticSharpeRatioSpec, ProbabilisticSharpeRatioResult>("probabilisticSharpeRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ProbabilisticSharpeRatioSpec, ProbabilisticSharpeRatioResult>("probabilisticSharpeRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-psrfigures", () =>
      trap<ProbabilisticSharpeRatioSpec, ProbabilisticSharpeRatioResult>("probabilisticSharpeRatio", { name: "other", op: "configure", psrfigures: [] })));
    lines.push(`clean ${describe(probabilisticSharpeRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(probabilisticSharpeRatio({ name: "main", op: "configure", psrfigures: [1, 0.5, 5, 1, 5] })));
    const g = gate({ question: "finish probabilistic-sharpe-ratio?" });
    const status = probabilisticSharpeRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
