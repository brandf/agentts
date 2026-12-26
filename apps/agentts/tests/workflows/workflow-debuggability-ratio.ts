// debuggability-ratio trap test workflow (sequence 2026-12-25be slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  debuggabilityRatio,
  type DebuggabilityRatioResult,
  type DebuggabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DebuggabilityRatioInput { mode: string; label: string }
export interface DebuggabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DebuggabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DebuggabilityRatioInput,
): DebuggabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(debuggabilityRatio({ name: "main", op: "configure", debuggabilityfigures: [760, 1000, 590] })));
    lines.push(describe(debuggabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(debuggabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(debuggabilityRatio({ name: "main", op: "configure", debuggabilityfigures: [760, 1000, 590] })));
    lines.push(attempt("bad-op", () => debuggabilityRatio({ name: "main", op: "peek" } as unknown as DebuggabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => debuggabilityRatio({ name: "main", op: "configure", debuggabilityfigures: [760, 1000, 590] })));
    lines.push(attempt("query-before-configure", () => debuggabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-debuggabilityfigures", () => debuggabilityRatio({ name: "other", op: "configure", debuggabilityfigures: [] } as unknown as DebuggabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => debuggabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DebuggabilityRatioSpec)));
    lines.push(attempt("debuggabilityfigures-on-query", () => debuggabilityRatio({ name: "main", op: "query", debuggabilityfigures: [760, 1000, 590], probe: 1 } as unknown as DebuggabilityRatioSpec)));
    lines.push(attempt("secret-name", () => debuggabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => debuggabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DebuggabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => debuggabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DebuggabilityRatioSpec)));
    lines.push(`clean ${describe(debuggabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(debuggabilityRatio({ name: "main", op: "configure", debuggabilityfigures: [760, 1000, 590] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DebuggabilityRatioSpec, DebuggabilityRatioResult>("debuggabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DebuggabilityRatioSpec, DebuggabilityRatioResult>("debuggabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-debuggabilityfigures", () =>
      trap<DebuggabilityRatioSpec, DebuggabilityRatioResult>("debuggabilityRatio", { name: "other", op: "configure", debuggabilityfigures: [] })));
    lines.push(`clean ${describe(debuggabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(debuggabilityRatio({ name: "main", op: "configure", debuggabilityfigures: [760, 1000, 590] })));
    const g = gate({ question: "finish debuggability-ratio?" });
    const status = debuggabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
