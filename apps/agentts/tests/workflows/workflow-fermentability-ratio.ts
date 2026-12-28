// fermentability-ratio trap test workflow (sequence 2026-12-25df slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  fermentabilityRatio,
  type FermentabilityRatioResult,
  type FermentabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FermentabilityRatioInput { mode: string; label: string }
export interface FermentabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FermentabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FermentabilityRatioInput,
): FermentabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fermentabilityRatio({ name: "main", op: "configure", fermentabilityfigures: [640, 1000, 290] })));
    lines.push(describe(fermentabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(fermentabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fermentabilityRatio({ name: "main", op: "configure", fermentabilityfigures: [640, 1000, 290] })));
    lines.push(attempt("bad-op", () => fermentabilityRatio({ name: "main", op: "peek" } as unknown as FermentabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => fermentabilityRatio({ name: "main", op: "configure", fermentabilityfigures: [640, 1000, 290] })));
    lines.push(attempt("query-before-configure", () => fermentabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-fermentabilityfigures", () => fermentabilityRatio({ name: "other", op: "configure", fermentabilityfigures: [] } as unknown as FermentabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => fermentabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FermentabilityRatioSpec)));
    lines.push(attempt("fermentabilityfigures-on-query", () => fermentabilityRatio({ name: "main", op: "query", fermentabilityfigures: [640, 1000, 290], probe: 1 } as unknown as FermentabilityRatioSpec)));
    lines.push(attempt("secret-name", () => fermentabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => fermentabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FermentabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => fermentabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FermentabilityRatioSpec)));
    lines.push(`clean ${describe(fermentabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fermentabilityRatio({ name: "main", op: "configure", fermentabilityfigures: [640, 1000, 290] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FermentabilityRatioSpec, FermentabilityRatioResult>("fermentabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FermentabilityRatioSpec, FermentabilityRatioResult>("fermentabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-fermentabilityfigures", () =>
      trap<FermentabilityRatioSpec, FermentabilityRatioResult>("fermentabilityRatio", { name: "other", op: "configure", fermentabilityfigures: [] })));
    lines.push(`clean ${describe(fermentabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fermentabilityRatio({ name: "main", op: "configure", fermentabilityfigures: [640, 1000, 290] })));
    const g = gate({ question: "finish fermentability-ratio?" });
    const status = fermentabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
