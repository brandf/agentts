// attrition-ratio trap test workflow (sequence 2026-12-25ax slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  attritionRatio,
  type AttritionRatioResult,
  type AttritionRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AttritionRatioInput { mode: string; label: string }
export interface AttritionRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AttritionRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AttritionRatioInput,
): AttritionRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(attritionRatio({ name: "main", op: "configure", attritionfigures: [140, 1000, 90] })));
    lines.push(describe(attritionRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(attritionRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(attritionRatio({ name: "main", op: "configure", attritionfigures: [140, 1000, 90] })));
    lines.push(attempt("bad-op", () => attritionRatio({ name: "main", op: "peek" } as unknown as AttritionRatioSpec)));
    lines.push(attempt("reconfigure", () => attritionRatio({ name: "main", op: "configure", attritionfigures: [140, 1000, 90] })));
    lines.push(attempt("query-before-configure", () => attritionRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-attritionfigures", () => attritionRatio({ name: "other", op: "configure", attritionfigures: [] } as unknown as AttritionRatioSpec)));
    lines.push(attempt("bad-probe", () => attritionRatio({ name: "main", op: "query", probe: 0 } as unknown as AttritionRatioSpec)));
    lines.push(attempt("attritionfigures-on-query", () => attritionRatio({ name: "main", op: "query", attritionfigures: [140, 1000, 90], probe: 1 } as unknown as AttritionRatioSpec)));
    lines.push(attempt("secret-name", () => attritionRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => attritionRatio({ name: "main", op: "status", password: "x" } as unknown as AttritionRatioSpec)));
    lines.push(attempt("unknown-field", () => attritionRatio({ name: "main", op: "status", retries: 3 } as unknown as AttritionRatioSpec)));
    lines.push(`clean ${describe(attritionRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(attritionRatio({ name: "main", op: "configure", attritionfigures: [140, 1000, 90] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AttritionRatioSpec, AttritionRatioResult>("attritionRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AttritionRatioSpec, AttritionRatioResult>("attritionRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-attritionfigures", () =>
      trap<AttritionRatioSpec, AttritionRatioResult>("attritionRatio", { name: "other", op: "configure", attritionfigures: [] })));
    lines.push(`clean ${describe(attritionRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(attritionRatio({ name: "main", op: "configure", attritionfigures: [140, 1000, 90] })));
    const g = gate({ question: "finish attrition-ratio?" });
    const status = attritionRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
