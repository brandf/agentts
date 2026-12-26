// priority-sector-lending-ratio trap test workflow (sequence 2026-12-25ao slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  prioritySectorLendingRatio,
  type PrioritySectorLendingRatioResult,
  type PrioritySectorLendingRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PrioritySectorLendingRatioInput { mode: string; label: string }
export interface PrioritySectorLendingRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PrioritySectorLendingRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PrioritySectorLendingRatioInput,
): PrioritySectorLendingRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(prioritySectorLendingRatio({ name: "main", op: "configure", pslfigures: [400, 1000, 150] })));
    lines.push(describe(prioritySectorLendingRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(prioritySectorLendingRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(prioritySectorLendingRatio({ name: "main", op: "configure", pslfigures: [400, 1000, 150] })));
    lines.push(attempt("bad-op", () => prioritySectorLendingRatio({ name: "main", op: "peek" } as unknown as PrioritySectorLendingRatioSpec)));
    lines.push(attempt("reconfigure", () => prioritySectorLendingRatio({ name: "main", op: "configure", pslfigures: [400, 1000, 150] })));
    lines.push(attempt("query-before-configure", () => prioritySectorLendingRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pslfigures", () => prioritySectorLendingRatio({ name: "other", op: "configure", pslfigures: [] } as unknown as PrioritySectorLendingRatioSpec)));
    lines.push(attempt("bad-probe", () => prioritySectorLendingRatio({ name: "main", op: "query", probe: 0 } as unknown as PrioritySectorLendingRatioSpec)));
    lines.push(attempt("pslfigures-on-query", () => prioritySectorLendingRatio({ name: "main", op: "query", pslfigures: [400, 1000, 150], probe: 1 } as unknown as PrioritySectorLendingRatioSpec)));
    lines.push(attempt("secret-name", () => prioritySectorLendingRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => prioritySectorLendingRatio({ name: "main", op: "status", password: "x" } as unknown as PrioritySectorLendingRatioSpec)));
    lines.push(attempt("unknown-field", () => prioritySectorLendingRatio({ name: "main", op: "status", retries: 3 } as unknown as PrioritySectorLendingRatioSpec)));
    lines.push(`clean ${describe(prioritySectorLendingRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(prioritySectorLendingRatio({ name: "main", op: "configure", pslfigures: [400, 1000, 150] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PrioritySectorLendingRatioSpec, PrioritySectorLendingRatioResult>("prioritySectorLendingRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PrioritySectorLendingRatioSpec, PrioritySectorLendingRatioResult>("prioritySectorLendingRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-pslfigures", () =>
      trap<PrioritySectorLendingRatioSpec, PrioritySectorLendingRatioResult>("prioritySectorLendingRatio", { name: "other", op: "configure", pslfigures: [] })));
    lines.push(`clean ${describe(prioritySectorLendingRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(prioritySectorLendingRatio({ name: "main", op: "configure", pslfigures: [400, 1000, 150] })));
    const g = gate({ question: "finish priority-sector-lending-ratio?" });
    const status = prioritySectorLendingRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
