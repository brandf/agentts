// bakeability-ratio trap test workflow (sequence 2026-12-25dc slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bakeabilityRatio,
  type BakeabilityRatioResult,
  type BakeabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BakeabilityRatioInput { mode: string; label: string }
export interface BakeabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BakeabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BakeabilityRatioInput,
): BakeabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bakeabilityRatio({ name: "main", op: "configure", bakeabilityfigures: [860, 1000, 470] })));
    lines.push(describe(bakeabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bakeabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bakeabilityRatio({ name: "main", op: "configure", bakeabilityfigures: [860, 1000, 470] })));
    lines.push(attempt("bad-op", () => bakeabilityRatio({ name: "main", op: "peek" } as unknown as BakeabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => bakeabilityRatio({ name: "main", op: "configure", bakeabilityfigures: [860, 1000, 470] })));
    lines.push(attempt("query-before-configure", () => bakeabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-bakeabilityfigures", () => bakeabilityRatio({ name: "other", op: "configure", bakeabilityfigures: [] } as unknown as BakeabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => bakeabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BakeabilityRatioSpec)));
    lines.push(attempt("bakeabilityfigures-on-query", () => bakeabilityRatio({ name: "main", op: "query", bakeabilityfigures: [860, 1000, 470], probe: 1 } as unknown as BakeabilityRatioSpec)));
    lines.push(attempt("secret-name", () => bakeabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bakeabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BakeabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => bakeabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BakeabilityRatioSpec)));
    lines.push(`clean ${describe(bakeabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bakeabilityRatio({ name: "main", op: "configure", bakeabilityfigures: [860, 1000, 470] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BakeabilityRatioSpec, BakeabilityRatioResult>("bakeabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BakeabilityRatioSpec, BakeabilityRatioResult>("bakeabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-bakeabilityfigures", () =>
      trap<BakeabilityRatioSpec, BakeabilityRatioResult>("bakeabilityRatio", { name: "other", op: "configure", bakeabilityfigures: [] })));
    lines.push(`clean ${describe(bakeabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bakeabilityRatio({ name: "main", op: "configure", bakeabilityfigures: [860, 1000, 470] })));
    const g = gate({ question: "finish bakeability-ratio?" });
    const status = bakeabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
