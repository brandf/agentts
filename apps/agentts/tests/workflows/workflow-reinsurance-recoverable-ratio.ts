// reinsurance-recoverable-ratio trap test workflow (sequence 2026-12-25aq slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reinsuranceRecoverableRatio,
  type ReinsuranceRecoverableRatioResult,
  type ReinsuranceRecoverableRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReinsuranceRecoverableRatioInput { mode: string; label: string }
export interface ReinsuranceRecoverableRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReinsuranceRecoverableRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReinsuranceRecoverableRatioInput,
): ReinsuranceRecoverableRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reinsuranceRecoverableRatio({ name: "main", op: "configure", recoverablefigures: [300, 1000, 120] })));
    lines.push(describe(reinsuranceRecoverableRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reinsuranceRecoverableRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reinsuranceRecoverableRatio({ name: "main", op: "configure", recoverablefigures: [300, 1000, 120] })));
    lines.push(attempt("bad-op", () => reinsuranceRecoverableRatio({ name: "main", op: "peek" } as unknown as ReinsuranceRecoverableRatioSpec)));
    lines.push(attempt("reconfigure", () => reinsuranceRecoverableRatio({ name: "main", op: "configure", recoverablefigures: [300, 1000, 120] })));
    lines.push(attempt("query-before-configure", () => reinsuranceRecoverableRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-recoverablefigures", () => reinsuranceRecoverableRatio({ name: "other", op: "configure", recoverablefigures: [] } as unknown as ReinsuranceRecoverableRatioSpec)));
    lines.push(attempt("bad-probe", () => reinsuranceRecoverableRatio({ name: "main", op: "query", probe: 0 } as unknown as ReinsuranceRecoverableRatioSpec)));
    lines.push(attempt("recoverablefigures-on-query", () => reinsuranceRecoverableRatio({ name: "main", op: "query", recoverablefigures: [300, 1000, 120], probe: 1 } as unknown as ReinsuranceRecoverableRatioSpec)));
    lines.push(attempt("secret-name", () => reinsuranceRecoverableRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reinsuranceRecoverableRatio({ name: "main", op: "status", password: "x" } as unknown as ReinsuranceRecoverableRatioSpec)));
    lines.push(attempt("unknown-field", () => reinsuranceRecoverableRatio({ name: "main", op: "status", retries: 3 } as unknown as ReinsuranceRecoverableRatioSpec)));
    lines.push(`clean ${describe(reinsuranceRecoverableRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reinsuranceRecoverableRatio({ name: "main", op: "configure", recoverablefigures: [300, 1000, 120] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReinsuranceRecoverableRatioSpec, ReinsuranceRecoverableRatioResult>("reinsuranceRecoverableRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReinsuranceRecoverableRatioSpec, ReinsuranceRecoverableRatioResult>("reinsuranceRecoverableRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-recoverablefigures", () =>
      trap<ReinsuranceRecoverableRatioSpec, ReinsuranceRecoverableRatioResult>("reinsuranceRecoverableRatio", { name: "other", op: "configure", recoverablefigures: [] })));
    lines.push(`clean ${describe(reinsuranceRecoverableRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reinsuranceRecoverableRatio({ name: "main", op: "configure", recoverablefigures: [300, 1000, 120] })));
    const g = gate({ question: "finish reinsurance-recoverable-ratio?" });
    const status = reinsuranceRecoverableRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
