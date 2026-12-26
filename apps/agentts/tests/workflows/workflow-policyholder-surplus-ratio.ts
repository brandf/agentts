// policyholder-surplus-ratio trap test workflow (sequence 2026-12-25aq slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  policyholderSurplusRatio,
  type PolicyholderSurplusRatioResult,
  type PolicyholderSurplusRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PolicyholderSurplusRatioInput { mode: string; label: string }
export interface PolicyholderSurplusRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PolicyholderSurplusRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PolicyholderSurplusRatioInput,
): PolicyholderSurplusRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(policyholderSurplusRatio({ name: "main", op: "configure", policyholdersurplusfigures: [400, 1000, 250] })));
    lines.push(describe(policyholderSurplusRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(policyholderSurplusRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(policyholderSurplusRatio({ name: "main", op: "configure", policyholdersurplusfigures: [400, 1000, 250] })));
    lines.push(attempt("bad-op", () => policyholderSurplusRatio({ name: "main", op: "peek" } as unknown as PolicyholderSurplusRatioSpec)));
    lines.push(attempt("reconfigure", () => policyholderSurplusRatio({ name: "main", op: "configure", policyholdersurplusfigures: [400, 1000, 250] })));
    lines.push(attempt("query-before-configure", () => policyholderSurplusRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-policyholdersurplusfigures", () => policyholderSurplusRatio({ name: "other", op: "configure", policyholdersurplusfigures: [] } as unknown as PolicyholderSurplusRatioSpec)));
    lines.push(attempt("bad-probe", () => policyholderSurplusRatio({ name: "main", op: "query", probe: 0 } as unknown as PolicyholderSurplusRatioSpec)));
    lines.push(attempt("policyholdersurplusfigures-on-query", () => policyholderSurplusRatio({ name: "main", op: "query", policyholdersurplusfigures: [400, 1000, 250], probe: 1 } as unknown as PolicyholderSurplusRatioSpec)));
    lines.push(attempt("secret-name", () => policyholderSurplusRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => policyholderSurplusRatio({ name: "main", op: "status", password: "x" } as unknown as PolicyholderSurplusRatioSpec)));
    lines.push(attempt("unknown-field", () => policyholderSurplusRatio({ name: "main", op: "status", retries: 3 } as unknown as PolicyholderSurplusRatioSpec)));
    lines.push(`clean ${describe(policyholderSurplusRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(policyholderSurplusRatio({ name: "main", op: "configure", policyholdersurplusfigures: [400, 1000, 250] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PolicyholderSurplusRatioSpec, PolicyholderSurplusRatioResult>("policyholderSurplusRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PolicyholderSurplusRatioSpec, PolicyholderSurplusRatioResult>("policyholderSurplusRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-policyholdersurplusfigures", () =>
      trap<PolicyholderSurplusRatioSpec, PolicyholderSurplusRatioResult>("policyholderSurplusRatio", { name: "other", op: "configure", policyholdersurplusfigures: [] })));
    lines.push(`clean ${describe(policyholderSurplusRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(policyholderSurplusRatio({ name: "main", op: "configure", policyholdersurplusfigures: [400, 1000, 250] })));
    const g = gate({ question: "finish policyholder-surplus-ratio?" });
    const status = policyholderSurplusRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
