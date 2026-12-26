// operating-cash-flow-ratio trap test workflow (sequence 2026-12-25ai slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  operatingCashFlowRatio,
  type OperatingCashFlowRatioResult,
  type OperatingCashFlowRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OperatingCashFlowRatioInput { mode: string; label: string }
export interface OperatingCashFlowRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OperatingCashFlowRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: OperatingCashFlowRatioInput,
): OperatingCashFlowRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(operatingCashFlowRatio({ name: "main", op: "configure", ocfratiofigures: [150, 100, 30] })));
    lines.push(describe(operatingCashFlowRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(operatingCashFlowRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(operatingCashFlowRatio({ name: "main", op: "configure", ocfratiofigures: [150, 100, 30] })));
    lines.push(attempt("bad-op", () => operatingCashFlowRatio({ name: "main", op: "peek" } as unknown as OperatingCashFlowRatioSpec)));
    lines.push(attempt("reconfigure", () => operatingCashFlowRatio({ name: "main", op: "configure", ocfratiofigures: [150, 100, 30] })));
    lines.push(attempt("query-before-configure", () => operatingCashFlowRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-ocfratiofigures", () => operatingCashFlowRatio({ name: "other", op: "configure", ocfratiofigures: [] } as unknown as OperatingCashFlowRatioSpec)));
    lines.push(attempt("bad-probe", () => operatingCashFlowRatio({ name: "main", op: "query", probe: 0 } as unknown as OperatingCashFlowRatioSpec)));
    lines.push(attempt("ocfratiofigures-on-query", () => operatingCashFlowRatio({ name: "main", op: "query", ocfratiofigures: [150, 100, 30], probe: 1 } as unknown as OperatingCashFlowRatioSpec)));
    lines.push(attempt("secret-name", () => operatingCashFlowRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => operatingCashFlowRatio({ name: "main", op: "status", password: "x" } as unknown as OperatingCashFlowRatioSpec)));
    lines.push(attempt("unknown-field", () => operatingCashFlowRatio({ name: "main", op: "status", retries: 3 } as unknown as OperatingCashFlowRatioSpec)));
    lines.push(`clean ${describe(operatingCashFlowRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(operatingCashFlowRatio({ name: "main", op: "configure", ocfratiofigures: [150, 100, 30] })));
    lines.push(attempt("direct-garbage", () =>
      trap<OperatingCashFlowRatioSpec, OperatingCashFlowRatioResult>("operatingCashFlowRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OperatingCashFlowRatioSpec, OperatingCashFlowRatioResult>("operatingCashFlowRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-ocfratiofigures", () =>
      trap<OperatingCashFlowRatioSpec, OperatingCashFlowRatioResult>("operatingCashFlowRatio", { name: "other", op: "configure", ocfratiofigures: [] })));
    lines.push(`clean ${describe(operatingCashFlowRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(operatingCashFlowRatio({ name: "main", op: "configure", ocfratiofigures: [150, 100, 30] })));
    const g = gate({ question: "finish operating-cash-flow-ratio?" });
    const status = operatingCashFlowRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
