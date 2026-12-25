// vanderweele-evalue trap test workflow (PM 2026-12-25g slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  vanderweeleEvalue,
  type VanderweeleEvalueResult,
  type VanderweeleEvalueSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface VanderweeleEvalueInput { mode: string; label: string }
export interface VanderweeleEvalueOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: VanderweeleEvalueResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: VanderweeleEvalueInput,
): VanderweeleEvalueOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(vanderweeleEvalue({ name: "main", op: "configure", riskratio: 2 })));
    lines.push(describe(vanderweeleEvalue({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(vanderweeleEvalue({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(vanderweeleEvalue({ name: "main", op: "configure", riskratio: 2 })));
    lines.push(attempt("bad-op", () => vanderweeleEvalue({ name: "main", op: "peek" } as unknown as VanderweeleEvalueSpec)));
    lines.push(attempt("reconfigure", () => vanderweeleEvalue({ name: "main", op: "configure", riskratio: 2 })));
    lines.push(attempt("query-before-configure", () => vanderweeleEvalue({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-riskratio", () => vanderweeleEvalue({ name: "other", op: "configure", riskratio: 0 } as unknown as VanderweeleEvalueSpec)));
    lines.push(attempt("bad-probe", () => vanderweeleEvalue({ name: "main", op: "query", probe: 0 } as unknown as VanderweeleEvalueSpec)));
    lines.push(attempt("riskratio-on-query", () => vanderweeleEvalue({ name: "main", op: "query", riskratio: 2, probe: 1 } as unknown as VanderweeleEvalueSpec)));
    lines.push(attempt("secret-name", () => vanderweeleEvalue({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => vanderweeleEvalue({ name: "main", op: "status", password: "x" } as unknown as VanderweeleEvalueSpec)));
    lines.push(attempt("unknown-field", () => vanderweeleEvalue({ name: "main", op: "status", retries: 3 } as unknown as VanderweeleEvalueSpec)));
    lines.push(`clean ${describe(vanderweeleEvalue({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(vanderweeleEvalue({ name: "main", op: "configure", riskratio: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<VanderweeleEvalueSpec, VanderweeleEvalueResult>("vanderweeleEvalue", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<VanderweeleEvalueSpec, VanderweeleEvalueResult>("vanderweeleEvalue", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-riskratio", () =>
      trap<VanderweeleEvalueSpec, VanderweeleEvalueResult>("vanderweeleEvalue", { name: "other", op: "configure", riskratio: 0 })));
    lines.push(`clean ${describe(vanderweeleEvalue({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(vanderweeleEvalue({ name: "main", op: "configure", riskratio: 2 })));
    const g = gate({ question: "finish vanderweele-evalue?" });
    const status = vanderweeleEvalue({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
