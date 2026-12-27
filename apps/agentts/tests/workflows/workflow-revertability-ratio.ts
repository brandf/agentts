// revertability-ratio trap test workflow (sequence 2026-12-25bs slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  revertabilityRatio,
  type RevertabilityRatioResult,
  type RevertabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RevertabilityRatioInput { mode: string; label: string }
export interface RevertabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RevertabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RevertabilityRatioInput,
): RevertabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(revertabilityRatio({ name: "main", op: "configure", revertabilityfigures: [760, 1000, 440] })));
    lines.push(describe(revertabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(revertabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(revertabilityRatio({ name: "main", op: "configure", revertabilityfigures: [760, 1000, 440] })));
    lines.push(attempt("bad-op", () => revertabilityRatio({ name: "main", op: "peek" } as unknown as RevertabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => revertabilityRatio({ name: "main", op: "configure", revertabilityfigures: [760, 1000, 440] })));
    lines.push(attempt("query-before-configure", () => revertabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-revertabilityfigures", () => revertabilityRatio({ name: "other", op: "configure", revertabilityfigures: [] } as unknown as RevertabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => revertabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RevertabilityRatioSpec)));
    lines.push(attempt("revertabilityfigures-on-query", () => revertabilityRatio({ name: "main", op: "query", revertabilityfigures: [760, 1000, 440], probe: 1 } as unknown as RevertabilityRatioSpec)));
    lines.push(attempt("secret-name", () => revertabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => revertabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RevertabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => revertabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RevertabilityRatioSpec)));
    lines.push(`clean ${describe(revertabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(revertabilityRatio({ name: "main", op: "configure", revertabilityfigures: [760, 1000, 440] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RevertabilityRatioSpec, RevertabilityRatioResult>("revertabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RevertabilityRatioSpec, RevertabilityRatioResult>("revertabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-revertabilityfigures", () =>
      trap<RevertabilityRatioSpec, RevertabilityRatioResult>("revertabilityRatio", { name: "other", op: "configure", revertabilityfigures: [] })));
    lines.push(`clean ${describe(revertabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(revertabilityRatio({ name: "main", op: "configure", revertabilityfigures: [760, 1000, 440] })));
    const g = gate({ question: "finish revertability-ratio?" });
    const status = revertabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
