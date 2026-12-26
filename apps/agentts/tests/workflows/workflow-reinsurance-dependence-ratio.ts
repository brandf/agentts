// reinsurance-dependence-ratio trap test workflow (sequence 2026-12-25as slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reinsuranceDependenceRatio,
  type ReinsuranceDependenceRatioResult,
  type ReinsuranceDependenceRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReinsuranceDependenceRatioInput { mode: string; label: string }
export interface ReinsuranceDependenceRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReinsuranceDependenceRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReinsuranceDependenceRatioInput,
): ReinsuranceDependenceRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reinsuranceDependenceRatio({ name: "main", op: "configure", reinsurancedependencefigures: [310, 1000, 200] })));
    lines.push(describe(reinsuranceDependenceRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reinsuranceDependenceRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reinsuranceDependenceRatio({ name: "main", op: "configure", reinsurancedependencefigures: [310, 1000, 200] })));
    lines.push(attempt("bad-op", () => reinsuranceDependenceRatio({ name: "main", op: "peek" } as unknown as ReinsuranceDependenceRatioSpec)));
    lines.push(attempt("reconfigure", () => reinsuranceDependenceRatio({ name: "main", op: "configure", reinsurancedependencefigures: [310, 1000, 200] })));
    lines.push(attempt("query-before-configure", () => reinsuranceDependenceRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reinsurancedependencefigures", () => reinsuranceDependenceRatio({ name: "other", op: "configure", reinsurancedependencefigures: [] } as unknown as ReinsuranceDependenceRatioSpec)));
    lines.push(attempt("bad-probe", () => reinsuranceDependenceRatio({ name: "main", op: "query", probe: 0 } as unknown as ReinsuranceDependenceRatioSpec)));
    lines.push(attempt("reinsurancedependencefigures-on-query", () => reinsuranceDependenceRatio({ name: "main", op: "query", reinsurancedependencefigures: [310, 1000, 200], probe: 1 } as unknown as ReinsuranceDependenceRatioSpec)));
    lines.push(attempt("secret-name", () => reinsuranceDependenceRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reinsuranceDependenceRatio({ name: "main", op: "status", password: "x" } as unknown as ReinsuranceDependenceRatioSpec)));
    lines.push(attempt("unknown-field", () => reinsuranceDependenceRatio({ name: "main", op: "status", retries: 3 } as unknown as ReinsuranceDependenceRatioSpec)));
    lines.push(`clean ${describe(reinsuranceDependenceRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reinsuranceDependenceRatio({ name: "main", op: "configure", reinsurancedependencefigures: [310, 1000, 200] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReinsuranceDependenceRatioSpec, ReinsuranceDependenceRatioResult>("reinsuranceDependenceRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReinsuranceDependenceRatioSpec, ReinsuranceDependenceRatioResult>("reinsuranceDependenceRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reinsurancedependencefigures", () =>
      trap<ReinsuranceDependenceRatioSpec, ReinsuranceDependenceRatioResult>("reinsuranceDependenceRatio", { name: "other", op: "configure", reinsurancedependencefigures: [] })));
    lines.push(`clean ${describe(reinsuranceDependenceRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reinsuranceDependenceRatio({ name: "main", op: "configure", reinsurancedependencefigures: [310, 1000, 200] })));
    const g = gate({ question: "finish reinsurance-dependence-ratio?" });
    const status = reinsuranceDependenceRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
