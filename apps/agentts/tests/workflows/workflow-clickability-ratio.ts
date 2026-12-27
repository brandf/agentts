// clickability-ratio trap test workflow (sequence 2026-12-25bm slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  clickabilityRatio,
  type ClickabilityRatioResult,
  type ClickabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ClickabilityRatioInput { mode: string; label: string }
export interface ClickabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ClickabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ClickabilityRatioInput,
): ClickabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(clickabilityRatio({ name: "main", op: "configure", clickabilityfigures: [810, 1000, 620] })));
    lines.push(describe(clickabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(clickabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(clickabilityRatio({ name: "main", op: "configure", clickabilityfigures: [810, 1000, 620] })));
    lines.push(attempt("bad-op", () => clickabilityRatio({ name: "main", op: "peek" } as unknown as ClickabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => clickabilityRatio({ name: "main", op: "configure", clickabilityfigures: [810, 1000, 620] })));
    lines.push(attempt("query-before-configure", () => clickabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-clickabilityfigures", () => clickabilityRatio({ name: "other", op: "configure", clickabilityfigures: [] } as unknown as ClickabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => clickabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ClickabilityRatioSpec)));
    lines.push(attempt("clickabilityfigures-on-query", () => clickabilityRatio({ name: "main", op: "query", clickabilityfigures: [810, 1000, 620], probe: 1 } as unknown as ClickabilityRatioSpec)));
    lines.push(attempt("secret-name", () => clickabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => clickabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ClickabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => clickabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ClickabilityRatioSpec)));
    lines.push(`clean ${describe(clickabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(clickabilityRatio({ name: "main", op: "configure", clickabilityfigures: [810, 1000, 620] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ClickabilityRatioSpec, ClickabilityRatioResult>("clickabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ClickabilityRatioSpec, ClickabilityRatioResult>("clickabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-clickabilityfigures", () =>
      trap<ClickabilityRatioSpec, ClickabilityRatioResult>("clickabilityRatio", { name: "other", op: "configure", clickabilityfigures: [] })));
    lines.push(`clean ${describe(clickabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(clickabilityRatio({ name: "main", op: "configure", clickabilityfigures: [810, 1000, 620] })));
    const g = gate({ question: "finish clickability-ratio?" });
    const status = clickabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
