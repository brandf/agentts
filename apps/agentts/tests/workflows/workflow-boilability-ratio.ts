// boilability-ratio trap test workflow (sequence 2026-12-25db slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  boilabilityRatio,
  type BoilabilityRatioResult,
  type BoilabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BoilabilityRatioInput { mode: string; label: string }
export interface BoilabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BoilabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BoilabilityRatioInput,
): BoilabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(boilabilityRatio({ name: "main", op: "configure", boilabilityfigures: [720, 1000, 360] })));
    lines.push(describe(boilabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(boilabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(boilabilityRatio({ name: "main", op: "configure", boilabilityfigures: [720, 1000, 360] })));
    lines.push(attempt("bad-op", () => boilabilityRatio({ name: "main", op: "peek" } as unknown as BoilabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => boilabilityRatio({ name: "main", op: "configure", boilabilityfigures: [720, 1000, 360] })));
    lines.push(attempt("query-before-configure", () => boilabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-boilabilityfigures", () => boilabilityRatio({ name: "other", op: "configure", boilabilityfigures: [] } as unknown as BoilabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => boilabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BoilabilityRatioSpec)));
    lines.push(attempt("boilabilityfigures-on-query", () => boilabilityRatio({ name: "main", op: "query", boilabilityfigures: [720, 1000, 360], probe: 1 } as unknown as BoilabilityRatioSpec)));
    lines.push(attempt("secret-name", () => boilabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => boilabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BoilabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => boilabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BoilabilityRatioSpec)));
    lines.push(`clean ${describe(boilabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(boilabilityRatio({ name: "main", op: "configure", boilabilityfigures: [720, 1000, 360] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BoilabilityRatioSpec, BoilabilityRatioResult>("boilabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BoilabilityRatioSpec, BoilabilityRatioResult>("boilabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-boilabilityfigures", () =>
      trap<BoilabilityRatioSpec, BoilabilityRatioResult>("boilabilityRatio", { name: "other", op: "configure", boilabilityfigures: [] })));
    lines.push(`clean ${describe(boilabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(boilabilityRatio({ name: "main", op: "configure", boilabilityfigures: [720, 1000, 360] })));
    const g = gate({ question: "finish boilability-ratio?" });
    const status = boilabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
