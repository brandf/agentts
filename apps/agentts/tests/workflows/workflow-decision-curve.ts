// decision-curve trap test workflow (PM 2026-12-25g slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  decisionCurve,
  type DecisionCurveResult,
  type DecisionCurveSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DecisionCurveInput { mode: string; label: string }
export interface DecisionCurveOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DecisionCurveResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DecisionCurveInput,
): DecisionCurveOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(decisionCurve({ name: "main", op: "configure", truepositives: 32, falsepositives: 18, total: 100, positives: 40, thresholdprob: 0.2 })));
    lines.push(describe(decisionCurve({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(decisionCurve({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(decisionCurve({ name: "main", op: "configure", truepositives: 32, falsepositives: 18, total: 100, positives: 40, thresholdprob: 0.2 })));
    lines.push(attempt("bad-op", () => decisionCurve({ name: "main", op: "peek" } as unknown as DecisionCurveSpec)));
    lines.push(attempt("reconfigure", () => decisionCurve({ name: "main", op: "configure", truepositives: 32, falsepositives: 18, total: 100, positives: 40, thresholdprob: 0.2 })));
    lines.push(attempt("query-before-configure", () => decisionCurve({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-truepositives", () => decisionCurve({ name: "other", op: "configure", truepositives: -1, falsepositives: 18, total: 100, positives: 40, thresholdprob: 0.2 } as unknown as DecisionCurveSpec)));
    lines.push(attempt("bad-falsepositives", () => decisionCurve({ name: "other", op: "configure", truepositives: 32, falsepositives: -1, total: 100, positives: 40, thresholdprob: 0.2 } as unknown as DecisionCurveSpec)));
    lines.push(attempt("bad-total", () => decisionCurve({ name: "other", op: "configure", truepositives: 32, falsepositives: 18, total: 0, positives: 40, thresholdprob: 0.2 } as unknown as DecisionCurveSpec)));
    lines.push(attempt("bad-positives", () => decisionCurve({ name: "other", op: "configure", truepositives: 32, falsepositives: 18, total: 100, positives: 0, thresholdprob: 0.2 } as unknown as DecisionCurveSpec)));
    lines.push(attempt("bad-thresholdprob", () => decisionCurve({ name: "other", op: "configure", truepositives: 32, falsepositives: 18, total: 100, positives: 40, thresholdprob: 2 } as unknown as DecisionCurveSpec)));
    lines.push(attempt("bad-probe", () => decisionCurve({ name: "main", op: "query", probe: 0 } as unknown as DecisionCurveSpec)));
    lines.push(attempt("truepositives-on-query", () => decisionCurve({ name: "main", op: "query", truepositives: 32, probe: 1 } as unknown as DecisionCurveSpec)));
    lines.push(attempt("secret-name", () => decisionCurve({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => decisionCurve({ name: "main", op: "status", password: "x" } as unknown as DecisionCurveSpec)));
    lines.push(attempt("unknown-field", () => decisionCurve({ name: "main", op: "status", retries: 3 } as unknown as DecisionCurveSpec)));
    lines.push(`clean ${describe(decisionCurve({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(decisionCurve({ name: "main", op: "configure", truepositives: 32, falsepositives: 18, total: 100, positives: 40, thresholdprob: 0.2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<DecisionCurveSpec, DecisionCurveResult>("decisionCurve", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DecisionCurveSpec, DecisionCurveResult>("decisionCurve", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-thresholdprob", () =>
      trap<DecisionCurveSpec, DecisionCurveResult>("decisionCurve", { name: "other", op: "configure", truepositives: 32, falsepositives: 18, total: 100, positives: 40, thresholdprob: 2 })));
    lines.push(`clean ${describe(decisionCurve({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(decisionCurve({ name: "main", op: "configure", truepositives: 32, falsepositives: 18, total: 100, positives: 40, thresholdprob: 0.2 })));
    const g = gate({ question: "finish decision-curve?" });
    const status = decisionCurve({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
