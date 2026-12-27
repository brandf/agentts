// settleability-ratio trap test workflow (sequence 2026-12-25cl slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  settleabilityRatio,
  type SettleabilityRatioResult,
  type SettleabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SettleabilityRatioInput { mode: string; label: string }
export interface SettleabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SettleabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SettleabilityRatioInput,
): SettleabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(settleabilityRatio({ name: "main", op: "configure", settleabilityfigures: [840, 1000, 590] })));
    lines.push(describe(settleabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(settleabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(settleabilityRatio({ name: "main", op: "configure", settleabilityfigures: [840, 1000, 590] })));
    lines.push(attempt("bad-op", () => settleabilityRatio({ name: "main", op: "peek" } as unknown as SettleabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => settleabilityRatio({ name: "main", op: "configure", settleabilityfigures: [840, 1000, 590] })));
    lines.push(attempt("query-before-configure", () => settleabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-settleabilityfigures", () => settleabilityRatio({ name: "other", op: "configure", settleabilityfigures: [] } as unknown as SettleabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => settleabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SettleabilityRatioSpec)));
    lines.push(attempt("settleabilityfigures-on-query", () => settleabilityRatio({ name: "main", op: "query", settleabilityfigures: [840, 1000, 590], probe: 1 } as unknown as SettleabilityRatioSpec)));
    lines.push(attempt("secret-name", () => settleabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => settleabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SettleabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => settleabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SettleabilityRatioSpec)));
    lines.push(`clean ${describe(settleabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(settleabilityRatio({ name: "main", op: "configure", settleabilityfigures: [840, 1000, 590] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SettleabilityRatioSpec, SettleabilityRatioResult>("settleabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SettleabilityRatioSpec, SettleabilityRatioResult>("settleabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-settleabilityfigures", () =>
      trap<SettleabilityRatioSpec, SettleabilityRatioResult>("settleabilityRatio", { name: "other", op: "configure", settleabilityfigures: [] })));
    lines.push(`clean ${describe(settleabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(settleabilityRatio({ name: "main", op: "configure", settleabilityfigures: [840, 1000, 590] })));
    const g = gate({ question: "finish settleability-ratio?" });
    const status = settleabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
