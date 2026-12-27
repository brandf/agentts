// collapsibility-ratio trap test workflow (sequence 2026-12-25bm slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  collapsibilityRatio,
  type CollapsibilityRatioResult,
  type CollapsibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CollapsibilityRatioInput { mode: string; label: string }
export interface CollapsibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CollapsibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CollapsibilityRatioInput,
): CollapsibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(collapsibilityRatio({ name: "main", op: "configure", collapsibilityfigures: [680, 1000, 430] })));
    lines.push(describe(collapsibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(collapsibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(collapsibilityRatio({ name: "main", op: "configure", collapsibilityfigures: [680, 1000, 430] })));
    lines.push(attempt("bad-op", () => collapsibilityRatio({ name: "main", op: "peek" } as unknown as CollapsibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => collapsibilityRatio({ name: "main", op: "configure", collapsibilityfigures: [680, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => collapsibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-collapsibilityfigures", () => collapsibilityRatio({ name: "other", op: "configure", collapsibilityfigures: [] } as unknown as CollapsibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => collapsibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CollapsibilityRatioSpec)));
    lines.push(attempt("collapsibilityfigures-on-query", () => collapsibilityRatio({ name: "main", op: "query", collapsibilityfigures: [680, 1000, 430], probe: 1 } as unknown as CollapsibilityRatioSpec)));
    lines.push(attempt("secret-name", () => collapsibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => collapsibilityRatio({ name: "main", op: "status", password: "x" } as unknown as CollapsibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => collapsibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CollapsibilityRatioSpec)));
    lines.push(`clean ${describe(collapsibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(collapsibilityRatio({ name: "main", op: "configure", collapsibilityfigures: [680, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CollapsibilityRatioSpec, CollapsibilityRatioResult>("collapsibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CollapsibilityRatioSpec, CollapsibilityRatioResult>("collapsibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-collapsibilityfigures", () =>
      trap<CollapsibilityRatioSpec, CollapsibilityRatioResult>("collapsibilityRatio", { name: "other", op: "configure", collapsibilityfigures: [] })));
    lines.push(`clean ${describe(collapsibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(collapsibilityRatio({ name: "main", op: "configure", collapsibilityfigures: [680, 1000, 430] })));
    const g = gate({ question: "finish collapsibility-ratio?" });
    const status = collapsibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
