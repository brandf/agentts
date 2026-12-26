// loss-ratio trap test workflow (sequence 2026-12-25ap slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  lossRatio,
  type LossRatioResult,
  type LossRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LossRatioInput { mode: string; label: string }
export interface LossRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LossRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LossRatioInput,
): LossRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lossRatio({ name: "main", op: "configure", lossfigures: [650, 1000, 500] })));
    lines.push(describe(lossRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(lossRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lossRatio({ name: "main", op: "configure", lossfigures: [650, 1000, 500] })));
    lines.push(attempt("bad-op", () => lossRatio({ name: "main", op: "peek" } as unknown as LossRatioSpec)));
    lines.push(attempt("reconfigure", () => lossRatio({ name: "main", op: "configure", lossfigures: [650, 1000, 500] })));
    lines.push(attempt("query-before-configure", () => lossRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-lossfigures", () => lossRatio({ name: "other", op: "configure", lossfigures: [] } as unknown as LossRatioSpec)));
    lines.push(attempt("bad-probe", () => lossRatio({ name: "main", op: "query", probe: 0 } as unknown as LossRatioSpec)));
    lines.push(attempt("lossfigures-on-query", () => lossRatio({ name: "main", op: "query", lossfigures: [650, 1000, 500], probe: 1 } as unknown as LossRatioSpec)));
    lines.push(attempt("secret-name", () => lossRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => lossRatio({ name: "main", op: "status", password: "x" } as unknown as LossRatioSpec)));
    lines.push(attempt("unknown-field", () => lossRatio({ name: "main", op: "status", retries: 3 } as unknown as LossRatioSpec)));
    lines.push(`clean ${describe(lossRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lossRatio({ name: "main", op: "configure", lossfigures: [650, 1000, 500] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LossRatioSpec, LossRatioResult>("lossRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LossRatioSpec, LossRatioResult>("lossRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-lossfigures", () =>
      trap<LossRatioSpec, LossRatioResult>("lossRatio", { name: "other", op: "configure", lossfigures: [] })));
    lines.push(`clean ${describe(lossRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lossRatio({ name: "main", op: "configure", lossfigures: [650, 1000, 500] })));
    const g = gate({ question: "finish loss-ratio?" });
    const status = lossRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
