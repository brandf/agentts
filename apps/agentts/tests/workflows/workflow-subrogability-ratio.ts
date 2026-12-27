// subrogability-ratio trap test workflow (sequence 2026-12-25cd slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  subrogabilityRatio,
  type SubrogabilityRatioResult,
  type SubrogabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SubrogabilityRatioInput { mode: string; label: string }
export interface SubrogabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SubrogabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SubrogabilityRatioInput,
): SubrogabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(subrogabilityRatio({ name: "main", op: "configure", subrogabilityfigures: [830, 1000, 490] })));
    lines.push(describe(subrogabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(subrogabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(subrogabilityRatio({ name: "main", op: "configure", subrogabilityfigures: [830, 1000, 490] })));
    lines.push(attempt("bad-op", () => subrogabilityRatio({ name: "main", op: "peek" } as unknown as SubrogabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => subrogabilityRatio({ name: "main", op: "configure", subrogabilityfigures: [830, 1000, 490] })));
    lines.push(attempt("query-before-configure", () => subrogabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-subrogabilityfigures", () => subrogabilityRatio({ name: "other", op: "configure", subrogabilityfigures: [] } as unknown as SubrogabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => subrogabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SubrogabilityRatioSpec)));
    lines.push(attempt("subrogabilityfigures-on-query", () => subrogabilityRatio({ name: "main", op: "query", subrogabilityfigures: [830, 1000, 490], probe: 1 } as unknown as SubrogabilityRatioSpec)));
    lines.push(attempt("secret-name", () => subrogabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => subrogabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SubrogabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => subrogabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SubrogabilityRatioSpec)));
    lines.push(`clean ${describe(subrogabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(subrogabilityRatio({ name: "main", op: "configure", subrogabilityfigures: [830, 1000, 490] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SubrogabilityRatioSpec, SubrogabilityRatioResult>("subrogabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SubrogabilityRatioSpec, SubrogabilityRatioResult>("subrogabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-subrogabilityfigures", () =>
      trap<SubrogabilityRatioSpec, SubrogabilityRatioResult>("subrogabilityRatio", { name: "other", op: "configure", subrogabilityfigures: [] })));
    lines.push(`clean ${describe(subrogabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(subrogabilityRatio({ name: "main", op: "configure", subrogabilityfigures: [830, 1000, 490] })));
    const g = gate({ question: "finish subrogability-ratio?" });
    const status = subrogabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
