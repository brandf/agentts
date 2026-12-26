// loss-control-ratio trap test workflow (sequence 2026-12-25av slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  lossControlRatio,
  type LossControlRatioResult,
  type LossControlRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LossControlRatioInput { mode: string; label: string }
export interface LossControlRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LossControlRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LossControlRatioInput,
): LossControlRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lossControlRatio({ name: "main", op: "configure", losscontrolfigures: [520, 1000, 410] })));
    lines.push(describe(lossControlRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(lossControlRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lossControlRatio({ name: "main", op: "configure", losscontrolfigures: [520, 1000, 410] })));
    lines.push(attempt("bad-op", () => lossControlRatio({ name: "main", op: "peek" } as unknown as LossControlRatioSpec)));
    lines.push(attempt("reconfigure", () => lossControlRatio({ name: "main", op: "configure", losscontrolfigures: [520, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => lossControlRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-losscontrolfigures", () => lossControlRatio({ name: "other", op: "configure", losscontrolfigures: [] } as unknown as LossControlRatioSpec)));
    lines.push(attempt("bad-probe", () => lossControlRatio({ name: "main", op: "query", probe: 0 } as unknown as LossControlRatioSpec)));
    lines.push(attempt("losscontrolfigures-on-query", () => lossControlRatio({ name: "main", op: "query", losscontrolfigures: [520, 1000, 410], probe: 1 } as unknown as LossControlRatioSpec)));
    lines.push(attempt("secret-name", () => lossControlRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => lossControlRatio({ name: "main", op: "status", password: "x" } as unknown as LossControlRatioSpec)));
    lines.push(attempt("unknown-field", () => lossControlRatio({ name: "main", op: "status", retries: 3 } as unknown as LossControlRatioSpec)));
    lines.push(`clean ${describe(lossControlRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lossControlRatio({ name: "main", op: "configure", losscontrolfigures: [520, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LossControlRatioSpec, LossControlRatioResult>("lossControlRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LossControlRatioSpec, LossControlRatioResult>("lossControlRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-losscontrolfigures", () =>
      trap<LossControlRatioSpec, LossControlRatioResult>("lossControlRatio", { name: "other", op: "configure", losscontrolfigures: [] })));
    lines.push(`clean ${describe(lossControlRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lossControlRatio({ name: "main", op: "configure", losscontrolfigures: [520, 1000, 410] })));
    const g = gate({ question: "finish loss-control-ratio?" });
    const status = lossControlRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
