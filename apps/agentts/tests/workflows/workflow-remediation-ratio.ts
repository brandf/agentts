// remediation-ratio trap test workflow (sequence 2026-12-25aw slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  remediationRatio,
  type RemediationRatioResult,
  type RemediationRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RemediationRatioInput { mode: string; label: string }
export interface RemediationRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RemediationRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RemediationRatioInput,
): RemediationRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(remediationRatio({ name: "main", op: "configure", remediationfigures: [450, 1000, 330] })));
    lines.push(describe(remediationRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(remediationRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(remediationRatio({ name: "main", op: "configure", remediationfigures: [450, 1000, 330] })));
    lines.push(attempt("bad-op", () => remediationRatio({ name: "main", op: "peek" } as unknown as RemediationRatioSpec)));
    lines.push(attempt("reconfigure", () => remediationRatio({ name: "main", op: "configure", remediationfigures: [450, 1000, 330] })));
    lines.push(attempt("query-before-configure", () => remediationRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-remediationfigures", () => remediationRatio({ name: "other", op: "configure", remediationfigures: [] } as unknown as RemediationRatioSpec)));
    lines.push(attempt("bad-probe", () => remediationRatio({ name: "main", op: "query", probe: 0 } as unknown as RemediationRatioSpec)));
    lines.push(attempt("remediationfigures-on-query", () => remediationRatio({ name: "main", op: "query", remediationfigures: [450, 1000, 330], probe: 1 } as unknown as RemediationRatioSpec)));
    lines.push(attempt("secret-name", () => remediationRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => remediationRatio({ name: "main", op: "status", password: "x" } as unknown as RemediationRatioSpec)));
    lines.push(attempt("unknown-field", () => remediationRatio({ name: "main", op: "status", retries: 3 } as unknown as RemediationRatioSpec)));
    lines.push(`clean ${describe(remediationRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(remediationRatio({ name: "main", op: "configure", remediationfigures: [450, 1000, 330] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RemediationRatioSpec, RemediationRatioResult>("remediationRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RemediationRatioSpec, RemediationRatioResult>("remediationRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-remediationfigures", () =>
      trap<RemediationRatioSpec, RemediationRatioResult>("remediationRatio", { name: "other", op: "configure", remediationfigures: [] })));
    lines.push(`clean ${describe(remediationRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(remediationRatio({ name: "main", op: "configure", remediationfigures: [450, 1000, 330] })));
    const g = gate({ question: "finish remediation-ratio?" });
    const status = remediationRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
