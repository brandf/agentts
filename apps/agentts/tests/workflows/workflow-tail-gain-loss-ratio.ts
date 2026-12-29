// tail-gain-loss-ratio trap test workflow (sequence 2026-12-29h slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tailGainLossRatio,
  type TailGainLossRatioResult,
  type TailGainLossRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TailGainLossRatioInput { mode: string; label: string }
export interface TailGainLossRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TailGainLossRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TailGainLossRatioInput,
): TailGainLossRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tailGainLossRatio({ name: "main", op: "configure", tailglfigures: [0.48, 0.16] })));
    lines.push(describe(tailGainLossRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(tailGainLossRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tailGainLossRatio({ name: "main", op: "configure", tailglfigures: [0.48, 0.16] })));
    lines.push(attempt("bad-op", () => tailGainLossRatio({ name: "main", op: "peek" } as unknown as TailGainLossRatioSpec)));
    lines.push(attempt("reconfigure", () => tailGainLossRatio({ name: "main", op: "configure", tailglfigures: [0.48, 0.16] })));
    lines.push(attempt("query-before-configure", () => tailGainLossRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-tailglfigures", () => tailGainLossRatio({ name: "other", op: "configure", tailglfigures: [] } as unknown as TailGainLossRatioSpec)));
    lines.push(attempt("bad-probe", () => tailGainLossRatio({ name: "main", op: "query", probe: 0 } as unknown as TailGainLossRatioSpec)));
    lines.push(attempt("tailglfigures-on-query", () => tailGainLossRatio({ name: "main", op: "query", tailglfigures: [0.48, 0.16], probe: 1 } as unknown as TailGainLossRatioSpec)));
    lines.push(attempt("secret-name", () => tailGainLossRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tailGainLossRatio({ name: "main", op: "status", password: "x" } as unknown as TailGainLossRatioSpec)));
    lines.push(attempt("unknown-field", () => tailGainLossRatio({ name: "main", op: "status", retries: 3 } as unknown as TailGainLossRatioSpec)));
    lines.push(`clean ${describe(tailGainLossRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tailGainLossRatio({ name: "main", op: "configure", tailglfigures: [0.48, 0.16] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TailGainLossRatioSpec, TailGainLossRatioResult>("tailGainLossRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TailGainLossRatioSpec, TailGainLossRatioResult>("tailGainLossRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-tailglfigures", () =>
      trap<TailGainLossRatioSpec, TailGainLossRatioResult>("tailGainLossRatio", { name: "other", op: "configure", tailglfigures: [] })));
    lines.push(`clean ${describe(tailGainLossRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tailGainLossRatio({ name: "main", op: "configure", tailglfigures: [0.48, 0.16] })));
    const g = gate({ question: "finish tail-gain-loss-ratio?" });
    const status = tailGainLossRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
