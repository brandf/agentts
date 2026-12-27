// labelability-ratio trap test workflow (sequence 2026-12-25bx slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  labelabilityRatio,
  type LabelabilityRatioResult,
  type LabelabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LabelabilityRatioInput { mode: string; label: string }
export interface LabelabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LabelabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LabelabilityRatioInput,
): LabelabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(labelabilityRatio({ name: "main", op: "configure", labelabilityfigures: [720, 1000, 440] })));
    lines.push(describe(labelabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(labelabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(labelabilityRatio({ name: "main", op: "configure", labelabilityfigures: [720, 1000, 440] })));
    lines.push(attempt("bad-op", () => labelabilityRatio({ name: "main", op: "peek" } as unknown as LabelabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => labelabilityRatio({ name: "main", op: "configure", labelabilityfigures: [720, 1000, 440] })));
    lines.push(attempt("query-before-configure", () => labelabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-labelabilityfigures", () => labelabilityRatio({ name: "other", op: "configure", labelabilityfigures: [] } as unknown as LabelabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => labelabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as LabelabilityRatioSpec)));
    lines.push(attempt("labelabilityfigures-on-query", () => labelabilityRatio({ name: "main", op: "query", labelabilityfigures: [720, 1000, 440], probe: 1 } as unknown as LabelabilityRatioSpec)));
    lines.push(attempt("secret-name", () => labelabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => labelabilityRatio({ name: "main", op: "status", password: "x" } as unknown as LabelabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => labelabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as LabelabilityRatioSpec)));
    lines.push(`clean ${describe(labelabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(labelabilityRatio({ name: "main", op: "configure", labelabilityfigures: [720, 1000, 440] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LabelabilityRatioSpec, LabelabilityRatioResult>("labelabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LabelabilityRatioSpec, LabelabilityRatioResult>("labelabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-labelabilityfigures", () =>
      trap<LabelabilityRatioSpec, LabelabilityRatioResult>("labelabilityRatio", { name: "other", op: "configure", labelabilityfigures: [] })));
    lines.push(`clean ${describe(labelabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(labelabilityRatio({ name: "main", op: "configure", labelabilityfigures: [720, 1000, 440] })));
    const g = gate({ question: "finish labelability-ratio?" });
    const status = labelabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
