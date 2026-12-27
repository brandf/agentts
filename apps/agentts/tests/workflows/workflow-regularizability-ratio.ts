// regularizability-ratio trap test workflow (sequence 2026-12-25bx slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  regularizabilityRatio,
  type RegularizabilityRatioResult,
  type RegularizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RegularizabilityRatioInput { mode: string; label: string }
export interface RegularizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RegularizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RegularizabilityRatioInput,
): RegularizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(regularizabilityRatio({ name: "main", op: "configure", regularizabilityfigures: [610, 1000, 380] })));
    lines.push(describe(regularizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(regularizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(regularizabilityRatio({ name: "main", op: "configure", regularizabilityfigures: [610, 1000, 380] })));
    lines.push(attempt("bad-op", () => regularizabilityRatio({ name: "main", op: "peek" } as unknown as RegularizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => regularizabilityRatio({ name: "main", op: "configure", regularizabilityfigures: [610, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => regularizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-regularizabilityfigures", () => regularizabilityRatio({ name: "other", op: "configure", regularizabilityfigures: [] } as unknown as RegularizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => regularizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RegularizabilityRatioSpec)));
    lines.push(attempt("regularizabilityfigures-on-query", () => regularizabilityRatio({ name: "main", op: "query", regularizabilityfigures: [610, 1000, 380], probe: 1 } as unknown as RegularizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => regularizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => regularizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RegularizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => regularizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RegularizabilityRatioSpec)));
    lines.push(`clean ${describe(regularizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(regularizabilityRatio({ name: "main", op: "configure", regularizabilityfigures: [610, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RegularizabilityRatioSpec, RegularizabilityRatioResult>("regularizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RegularizabilityRatioSpec, RegularizabilityRatioResult>("regularizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-regularizabilityfigures", () =>
      trap<RegularizabilityRatioSpec, RegularizabilityRatioResult>("regularizabilityRatio", { name: "other", op: "configure", regularizabilityfigures: [] })));
    lines.push(`clean ${describe(regularizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(regularizabilityRatio({ name: "main", op: "configure", regularizabilityfigures: [610, 1000, 380] })));
    const g = gate({ question: "finish regularizability-ratio?" });
    const status = regularizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
