// classificationability-ratio trap test workflow (sequence 2026-12-25cx slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  classificationabilityRatio,
  type ClassificationabilityRatioResult,
  type ClassificationabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ClassificationabilityRatioInput { mode: string; label: string }
export interface ClassificationabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ClassificationabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ClassificationabilityRatioInput,
): ClassificationabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(classificationabilityRatio({ name: "main", op: "configure", classificationabilityfigures: [910, 1000, 640] })));
    lines.push(describe(classificationabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(classificationabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(classificationabilityRatio({ name: "main", op: "configure", classificationabilityfigures: [910, 1000, 640] })));
    lines.push(attempt("bad-op", () => classificationabilityRatio({ name: "main", op: "peek" } as unknown as ClassificationabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => classificationabilityRatio({ name: "main", op: "configure", classificationabilityfigures: [910, 1000, 640] })));
    lines.push(attempt("query-before-configure", () => classificationabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-classificationabilityfigures", () => classificationabilityRatio({ name: "other", op: "configure", classificationabilityfigures: [] } as unknown as ClassificationabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => classificationabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ClassificationabilityRatioSpec)));
    lines.push(attempt("classificationabilityfigures-on-query", () => classificationabilityRatio({ name: "main", op: "query", classificationabilityfigures: [910, 1000, 640], probe: 1 } as unknown as ClassificationabilityRatioSpec)));
    lines.push(attempt("secret-name", () => classificationabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => classificationabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ClassificationabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => classificationabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ClassificationabilityRatioSpec)));
    lines.push(`clean ${describe(classificationabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(classificationabilityRatio({ name: "main", op: "configure", classificationabilityfigures: [910, 1000, 640] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ClassificationabilityRatioSpec, ClassificationabilityRatioResult>("classificationabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ClassificationabilityRatioSpec, ClassificationabilityRatioResult>("classificationabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-classificationabilityfigures", () =>
      trap<ClassificationabilityRatioSpec, ClassificationabilityRatioResult>("classificationabilityRatio", { name: "other", op: "configure", classificationabilityfigures: [] })));
    lines.push(`clean ${describe(classificationabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(classificationabilityRatio({ name: "main", op: "configure", classificationabilityfigures: [910, 1000, 640] })));
    const g = gate({ question: "finish classificationability-ratio?" });
    const status = classificationabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
