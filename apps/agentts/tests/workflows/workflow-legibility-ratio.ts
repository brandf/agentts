// legibility-ratio trap test workflow (sequence 2026-12-25bz slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  legibilityRatio,
  type LegibilityRatioResult,
  type LegibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LegibilityRatioInput { mode: string; label: string }
export interface LegibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LegibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LegibilityRatioInput,
): LegibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(legibilityRatio({ name: "main", op: "configure", legibilityfigures: [760, 1000, 480] })));
    lines.push(describe(legibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(legibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(legibilityRatio({ name: "main", op: "configure", legibilityfigures: [760, 1000, 480] })));
    lines.push(attempt("bad-op", () => legibilityRatio({ name: "main", op: "peek" } as unknown as LegibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => legibilityRatio({ name: "main", op: "configure", legibilityfigures: [760, 1000, 480] })));
    lines.push(attempt("query-before-configure", () => legibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-legibilityfigures", () => legibilityRatio({ name: "other", op: "configure", legibilityfigures: [] } as unknown as LegibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => legibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as LegibilityRatioSpec)));
    lines.push(attempt("legibilityfigures-on-query", () => legibilityRatio({ name: "main", op: "query", legibilityfigures: [760, 1000, 480], probe: 1 } as unknown as LegibilityRatioSpec)));
    lines.push(attempt("secret-name", () => legibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => legibilityRatio({ name: "main", op: "status", password: "x" } as unknown as LegibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => legibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as LegibilityRatioSpec)));
    lines.push(`clean ${describe(legibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(legibilityRatio({ name: "main", op: "configure", legibilityfigures: [760, 1000, 480] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LegibilityRatioSpec, LegibilityRatioResult>("legibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LegibilityRatioSpec, LegibilityRatioResult>("legibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-legibilityfigures", () =>
      trap<LegibilityRatioSpec, LegibilityRatioResult>("legibilityRatio", { name: "other", op: "configure", legibilityfigures: [] })));
    lines.push(`clean ${describe(legibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(legibilityRatio({ name: "main", op: "configure", legibilityfigures: [760, 1000, 480] })));
    const g = gate({ question: "finish legibility-ratio?" });
    const status = legibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
