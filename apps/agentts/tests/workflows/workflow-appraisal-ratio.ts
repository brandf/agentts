// appraisal-ratio trap test workflow (sequence 2026-12-25ac slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  appraisalRatio,
  type AppraisalRatioResult,
  type AppraisalRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AppraisalRatioInput { mode: string; label: string }
export interface AppraisalRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AppraisalRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AppraisalRatioInput,
): AppraisalRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(appraisalRatio({ name: "main", op: "configure", residual: [0.06, 0.04, 0.02] })));
    lines.push(describe(appraisalRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(appraisalRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(appraisalRatio({ name: "main", op: "configure", residual: [0.06, 0.04, 0.02] })));
    lines.push(attempt("bad-op", () => appraisalRatio({ name: "main", op: "peek" } as unknown as AppraisalRatioSpec)));
    lines.push(attempt("reconfigure", () => appraisalRatio({ name: "main", op: "configure", residual: [0.06, 0.04, 0.02] })));
    lines.push(attempt("query-before-configure", () => appraisalRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-residual", () => appraisalRatio({ name: "other", op: "configure", residual: [] } as unknown as AppraisalRatioSpec)));
    lines.push(attempt("bad-probe", () => appraisalRatio({ name: "main", op: "query", probe: 0 } as unknown as AppraisalRatioSpec)));
    lines.push(attempt("residual-on-query", () => appraisalRatio({ name: "main", op: "query", residual: [0.06, 0.04, 0.02], probe: 1 } as unknown as AppraisalRatioSpec)));
    lines.push(attempt("secret-name", () => appraisalRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => appraisalRatio({ name: "main", op: "status", password: "x" } as unknown as AppraisalRatioSpec)));
    lines.push(attempt("unknown-field", () => appraisalRatio({ name: "main", op: "status", retries: 3 } as unknown as AppraisalRatioSpec)));
    lines.push(`clean ${describe(appraisalRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(appraisalRatio({ name: "main", op: "configure", residual: [0.06, 0.04, 0.02] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AppraisalRatioSpec, AppraisalRatioResult>("appraisalRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AppraisalRatioSpec, AppraisalRatioResult>("appraisalRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-residual", () =>
      trap<AppraisalRatioSpec, AppraisalRatioResult>("appraisalRatio", { name: "other", op: "configure", residual: [] })));
    lines.push(`clean ${describe(appraisalRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(appraisalRatio({ name: "main", op: "configure", residual: [0.06, 0.04, 0.02] })));
    const g = gate({ question: "finish appraisal-ratio?" });
    const status = appraisalRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
