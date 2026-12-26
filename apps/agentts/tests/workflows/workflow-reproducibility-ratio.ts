// reproducibility-ratio trap test workflow (sequence 2026-12-25bc slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reproducibilityRatio,
  type ReproducibilityRatioResult,
  type ReproducibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReproducibilityRatioInput { mode: string; label: string }
export interface ReproducibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReproducibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReproducibilityRatioInput,
): ReproducibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reproducibilityRatio({ name: "main", op: "configure", reproducibilityfigures: [910, 1000, 830] })));
    lines.push(describe(reproducibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reproducibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reproducibilityRatio({ name: "main", op: "configure", reproducibilityfigures: [910, 1000, 830] })));
    lines.push(attempt("bad-op", () => reproducibilityRatio({ name: "main", op: "peek" } as unknown as ReproducibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => reproducibilityRatio({ name: "main", op: "configure", reproducibilityfigures: [910, 1000, 830] })));
    lines.push(attempt("query-before-configure", () => reproducibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reproducibilityfigures", () => reproducibilityRatio({ name: "other", op: "configure", reproducibilityfigures: [] } as unknown as ReproducibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => reproducibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ReproducibilityRatioSpec)));
    lines.push(attempt("reproducibilityfigures-on-query", () => reproducibilityRatio({ name: "main", op: "query", reproducibilityfigures: [910, 1000, 830], probe: 1 } as unknown as ReproducibilityRatioSpec)));
    lines.push(attempt("secret-name", () => reproducibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reproducibilityRatio({ name: "main", op: "status", password: "x" } as unknown as ReproducibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => reproducibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ReproducibilityRatioSpec)));
    lines.push(`clean ${describe(reproducibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reproducibilityRatio({ name: "main", op: "configure", reproducibilityfigures: [910, 1000, 830] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReproducibilityRatioSpec, ReproducibilityRatioResult>("reproducibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReproducibilityRatioSpec, ReproducibilityRatioResult>("reproducibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reproducibilityfigures", () =>
      trap<ReproducibilityRatioSpec, ReproducibilityRatioResult>("reproducibilityRatio", { name: "other", op: "configure", reproducibilityfigures: [] })));
    lines.push(`clean ${describe(reproducibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reproducibilityRatio({ name: "main", op: "configure", reproducibilityfigures: [910, 1000, 830] })));
    const g = gate({ question: "finish reproducibility-ratio?" });
    const status = reproducibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
