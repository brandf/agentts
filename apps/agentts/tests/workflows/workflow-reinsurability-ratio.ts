// reinsurability-ratio trap test workflow (sequence 2026-12-25cg slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reinsurabilityRatio,
  type ReinsurabilityRatioResult,
  type ReinsurabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReinsurabilityRatioInput { mode: string; label: string }
export interface ReinsurabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReinsurabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReinsurabilityRatioInput,
): ReinsurabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reinsurabilityRatio({ name: "main", op: "configure", reinsurabilityfigures: [810, 1000, 470] })));
    lines.push(describe(reinsurabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reinsurabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reinsurabilityRatio({ name: "main", op: "configure", reinsurabilityfigures: [810, 1000, 470] })));
    lines.push(attempt("bad-op", () => reinsurabilityRatio({ name: "main", op: "peek" } as unknown as ReinsurabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => reinsurabilityRatio({ name: "main", op: "configure", reinsurabilityfigures: [810, 1000, 470] })));
    lines.push(attempt("query-before-configure", () => reinsurabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reinsurabilityfigures", () => reinsurabilityRatio({ name: "other", op: "configure", reinsurabilityfigures: [] } as unknown as ReinsurabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => reinsurabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ReinsurabilityRatioSpec)));
    lines.push(attempt("reinsurabilityfigures-on-query", () => reinsurabilityRatio({ name: "main", op: "query", reinsurabilityfigures: [810, 1000, 470], probe: 1 } as unknown as ReinsurabilityRatioSpec)));
    lines.push(attempt("secret-name", () => reinsurabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reinsurabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ReinsurabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => reinsurabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ReinsurabilityRatioSpec)));
    lines.push(`clean ${describe(reinsurabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reinsurabilityRatio({ name: "main", op: "configure", reinsurabilityfigures: [810, 1000, 470] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReinsurabilityRatioSpec, ReinsurabilityRatioResult>("reinsurabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReinsurabilityRatioSpec, ReinsurabilityRatioResult>("reinsurabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reinsurabilityfigures", () =>
      trap<ReinsurabilityRatioSpec, ReinsurabilityRatioResult>("reinsurabilityRatio", { name: "other", op: "configure", reinsurabilityfigures: [] })));
    lines.push(`clean ${describe(reinsurabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reinsurabilityRatio({ name: "main", op: "configure", reinsurabilityfigures: [810, 1000, 470] })));
    const g = gate({ question: "finish reinsurability-ratio?" });
    const status = reinsurabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
