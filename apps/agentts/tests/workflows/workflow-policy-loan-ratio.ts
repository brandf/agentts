// policy-loan-ratio trap test workflow (sequence 2026-12-25ar slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  policyLoanRatio,
  type PolicyLoanRatioResult,
  type PolicyLoanRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PolicyLoanRatioInput { mode: string; label: string }
export interface PolicyLoanRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PolicyLoanRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PolicyLoanRatioInput,
): PolicyLoanRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(policyLoanRatio({ name: "main", op: "configure", policyloanfigures: [180, 1000, 120] })));
    lines.push(describe(policyLoanRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(policyLoanRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(policyLoanRatio({ name: "main", op: "configure", policyloanfigures: [180, 1000, 120] })));
    lines.push(attempt("bad-op", () => policyLoanRatio({ name: "main", op: "peek" } as unknown as PolicyLoanRatioSpec)));
    lines.push(attempt("reconfigure", () => policyLoanRatio({ name: "main", op: "configure", policyloanfigures: [180, 1000, 120] })));
    lines.push(attempt("query-before-configure", () => policyLoanRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-policyloanfigures", () => policyLoanRatio({ name: "other", op: "configure", policyloanfigures: [] } as unknown as PolicyLoanRatioSpec)));
    lines.push(attempt("bad-probe", () => policyLoanRatio({ name: "main", op: "query", probe: 0 } as unknown as PolicyLoanRatioSpec)));
    lines.push(attempt("policyloanfigures-on-query", () => policyLoanRatio({ name: "main", op: "query", policyloanfigures: [180, 1000, 120], probe: 1 } as unknown as PolicyLoanRatioSpec)));
    lines.push(attempt("secret-name", () => policyLoanRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => policyLoanRatio({ name: "main", op: "status", password: "x" } as unknown as PolicyLoanRatioSpec)));
    lines.push(attempt("unknown-field", () => policyLoanRatio({ name: "main", op: "status", retries: 3 } as unknown as PolicyLoanRatioSpec)));
    lines.push(`clean ${describe(policyLoanRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(policyLoanRatio({ name: "main", op: "configure", policyloanfigures: [180, 1000, 120] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PolicyLoanRatioSpec, PolicyLoanRatioResult>("policyLoanRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PolicyLoanRatioSpec, PolicyLoanRatioResult>("policyLoanRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-policyloanfigures", () =>
      trap<PolicyLoanRatioSpec, PolicyLoanRatioResult>("policyLoanRatio", { name: "other", op: "configure", policyloanfigures: [] })));
    lines.push(`clean ${describe(policyLoanRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(policyLoanRatio({ name: "main", op: "configure", policyloanfigures: [180, 1000, 120] })));
    const g = gate({ question: "finish policy-loan-ratio?" });
    const status = policyLoanRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
