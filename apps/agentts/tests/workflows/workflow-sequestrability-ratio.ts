// sequestrability-ratio trap test workflow (sequence 2026-12-25ce slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sequestrabilityRatio,
  type SequestrabilityRatioResult,
  type SequestrabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SequestrabilityRatioInput { mode: string; label: string }
export interface SequestrabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SequestrabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SequestrabilityRatioInput,
): SequestrabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sequestrabilityRatio({ name: "main", op: "configure", sequestrabilityfigures: [810, 1000, 520] })));
    lines.push(describe(sequestrabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sequestrabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sequestrabilityRatio({ name: "main", op: "configure", sequestrabilityfigures: [810, 1000, 520] })));
    lines.push(attempt("bad-op", () => sequestrabilityRatio({ name: "main", op: "peek" } as unknown as SequestrabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => sequestrabilityRatio({ name: "main", op: "configure", sequestrabilityfigures: [810, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => sequestrabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sequestrabilityfigures", () => sequestrabilityRatio({ name: "other", op: "configure", sequestrabilityfigures: [] } as unknown as SequestrabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => sequestrabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SequestrabilityRatioSpec)));
    lines.push(attempt("sequestrabilityfigures-on-query", () => sequestrabilityRatio({ name: "main", op: "query", sequestrabilityfigures: [810, 1000, 520], probe: 1 } as unknown as SequestrabilityRatioSpec)));
    lines.push(attempt("secret-name", () => sequestrabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sequestrabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SequestrabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => sequestrabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SequestrabilityRatioSpec)));
    lines.push(`clean ${describe(sequestrabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sequestrabilityRatio({ name: "main", op: "configure", sequestrabilityfigures: [810, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SequestrabilityRatioSpec, SequestrabilityRatioResult>("sequestrabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SequestrabilityRatioSpec, SequestrabilityRatioResult>("sequestrabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sequestrabilityfigures", () =>
      trap<SequestrabilityRatioSpec, SequestrabilityRatioResult>("sequestrabilityRatio", { name: "other", op: "configure", sequestrabilityfigures: [] })));
    lines.push(`clean ${describe(sequestrabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sequestrabilityRatio({ name: "main", op: "configure", sequestrabilityfigures: [810, 1000, 520] })));
    const g = gate({ question: "finish sequestrability-ratio?" });
    const status = sequestrabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
