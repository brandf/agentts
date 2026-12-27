// cutability-ratio trap test workflow (sequence 2026-12-25bq slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cutabilityRatio,
  type CutabilityRatioResult,
  type CutabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CutabilityRatioInput { mode: string; label: string }
export interface CutabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CutabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CutabilityRatioInput,
): CutabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cutabilityRatio({ name: "main", op: "configure", cutabilityfigures: [660, 1000, 380] })));
    lines.push(describe(cutabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cutabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cutabilityRatio({ name: "main", op: "configure", cutabilityfigures: [660, 1000, 380] })));
    lines.push(attempt("bad-op", () => cutabilityRatio({ name: "main", op: "peek" } as unknown as CutabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => cutabilityRatio({ name: "main", op: "configure", cutabilityfigures: [660, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => cutabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cutabilityfigures", () => cutabilityRatio({ name: "other", op: "configure", cutabilityfigures: [] } as unknown as CutabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => cutabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CutabilityRatioSpec)));
    lines.push(attempt("cutabilityfigures-on-query", () => cutabilityRatio({ name: "main", op: "query", cutabilityfigures: [660, 1000, 380], probe: 1 } as unknown as CutabilityRatioSpec)));
    lines.push(attempt("secret-name", () => cutabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cutabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CutabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => cutabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CutabilityRatioSpec)));
    lines.push(`clean ${describe(cutabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cutabilityRatio({ name: "main", op: "configure", cutabilityfigures: [660, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CutabilityRatioSpec, CutabilityRatioResult>("cutabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CutabilityRatioSpec, CutabilityRatioResult>("cutabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cutabilityfigures", () =>
      trap<CutabilityRatioSpec, CutabilityRatioResult>("cutabilityRatio", { name: "other", op: "configure", cutabilityfigures: [] })));
    lines.push(`clean ${describe(cutabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cutabilityRatio({ name: "main", op: "configure", cutabilityfigures: [660, 1000, 380] })));
    const g = gate({ question: "finish cutability-ratio?" });
    const status = cutabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
