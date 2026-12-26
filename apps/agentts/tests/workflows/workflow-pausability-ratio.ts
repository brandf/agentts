// pausability-ratio trap test workflow (sequence 2026-12-25bf slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pausabilityRatio,
  type PausabilityRatioResult,
  type PausabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PausabilityRatioInput { mode: string; label: string }
export interface PausabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PausabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PausabilityRatioInput,
): PausabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pausabilityRatio({ name: "main", op: "configure", pausabilityfigures: [710, 1000, 490] })));
    lines.push(describe(pausabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(pausabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pausabilityRatio({ name: "main", op: "configure", pausabilityfigures: [710, 1000, 490] })));
    lines.push(attempt("bad-op", () => pausabilityRatio({ name: "main", op: "peek" } as unknown as PausabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => pausabilityRatio({ name: "main", op: "configure", pausabilityfigures: [710, 1000, 490] })));
    lines.push(attempt("query-before-configure", () => pausabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pausabilityfigures", () => pausabilityRatio({ name: "other", op: "configure", pausabilityfigures: [] } as unknown as PausabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => pausabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PausabilityRatioSpec)));
    lines.push(attempt("pausabilityfigures-on-query", () => pausabilityRatio({ name: "main", op: "query", pausabilityfigures: [710, 1000, 490], probe: 1 } as unknown as PausabilityRatioSpec)));
    lines.push(attempt("secret-name", () => pausabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pausabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PausabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => pausabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PausabilityRatioSpec)));
    lines.push(`clean ${describe(pausabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pausabilityRatio({ name: "main", op: "configure", pausabilityfigures: [710, 1000, 490] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PausabilityRatioSpec, PausabilityRatioResult>("pausabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PausabilityRatioSpec, PausabilityRatioResult>("pausabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-pausabilityfigures", () =>
      trap<PausabilityRatioSpec, PausabilityRatioResult>("pausabilityRatio", { name: "other", op: "configure", pausabilityfigures: [] })));
    lines.push(`clean ${describe(pausabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pausabilityRatio({ name: "main", op: "configure", pausabilityfigures: [710, 1000, 490] })));
    const g = gate({ question: "finish pausability-ratio?" });
    const status = pausabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
