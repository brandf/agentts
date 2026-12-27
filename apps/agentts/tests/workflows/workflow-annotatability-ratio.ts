// annotatability-ratio trap test workflow (sequence 2026-12-25bk slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  annotatabilityRatio,
  type AnnotatabilityRatioResult,
  type AnnotatabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AnnotatabilityRatioInput { mode: string; label: string }
export interface AnnotatabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AnnotatabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AnnotatabilityRatioInput,
): AnnotatabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(annotatabilityRatio({ name: "main", op: "configure", annotatabilityfigures: [580, 1000, 330] })));
    lines.push(describe(annotatabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(annotatabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(annotatabilityRatio({ name: "main", op: "configure", annotatabilityfigures: [580, 1000, 330] })));
    lines.push(attempt("bad-op", () => annotatabilityRatio({ name: "main", op: "peek" } as unknown as AnnotatabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => annotatabilityRatio({ name: "main", op: "configure", annotatabilityfigures: [580, 1000, 330] })));
    lines.push(attempt("query-before-configure", () => annotatabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-annotatabilityfigures", () => annotatabilityRatio({ name: "other", op: "configure", annotatabilityfigures: [] } as unknown as AnnotatabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => annotatabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AnnotatabilityRatioSpec)));
    lines.push(attempt("annotatabilityfigures-on-query", () => annotatabilityRatio({ name: "main", op: "query", annotatabilityfigures: [580, 1000, 330], probe: 1 } as unknown as AnnotatabilityRatioSpec)));
    lines.push(attempt("secret-name", () => annotatabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => annotatabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AnnotatabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => annotatabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AnnotatabilityRatioSpec)));
    lines.push(`clean ${describe(annotatabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(annotatabilityRatio({ name: "main", op: "configure", annotatabilityfigures: [580, 1000, 330] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AnnotatabilityRatioSpec, AnnotatabilityRatioResult>("annotatabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AnnotatabilityRatioSpec, AnnotatabilityRatioResult>("annotatabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-annotatabilityfigures", () =>
      trap<AnnotatabilityRatioSpec, AnnotatabilityRatioResult>("annotatabilityRatio", { name: "other", op: "configure", annotatabilityfigures: [] })));
    lines.push(`clean ${describe(annotatabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(annotatabilityRatio({ name: "main", op: "configure", annotatabilityfigures: [580, 1000, 330] })));
    const g = gate({ question: "finish annotatability-ratio?" });
    const status = annotatabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
