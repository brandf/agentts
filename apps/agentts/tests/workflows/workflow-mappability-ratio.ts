// mappability-ratio trap test workflow (sequence 2026-12-25cs slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  mappabilityRatio,
  type MappabilityRatioResult,
  type MappabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MappabilityRatioInput { mode: string; label: string }
export interface MappabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MappabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MappabilityRatioInput,
): MappabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(mappabilityRatio({ name: "main", op: "configure", mappabilityfigures: [840, 1000, 520] })));
    lines.push(describe(mappabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(mappabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(mappabilityRatio({ name: "main", op: "configure", mappabilityfigures: [840, 1000, 520] })));
    lines.push(attempt("bad-op", () => mappabilityRatio({ name: "main", op: "peek" } as unknown as MappabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => mappabilityRatio({ name: "main", op: "configure", mappabilityfigures: [840, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => mappabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-mappabilityfigures", () => mappabilityRatio({ name: "other", op: "configure", mappabilityfigures: [] } as unknown as MappabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => mappabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MappabilityRatioSpec)));
    lines.push(attempt("mappabilityfigures-on-query", () => mappabilityRatio({ name: "main", op: "query", mappabilityfigures: [840, 1000, 520], probe: 1 } as unknown as MappabilityRatioSpec)));
    lines.push(attempt("secret-name", () => mappabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => mappabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MappabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => mappabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MappabilityRatioSpec)));
    lines.push(`clean ${describe(mappabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(mappabilityRatio({ name: "main", op: "configure", mappabilityfigures: [840, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MappabilityRatioSpec, MappabilityRatioResult>("mappabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MappabilityRatioSpec, MappabilityRatioResult>("mappabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-mappabilityfigures", () =>
      trap<MappabilityRatioSpec, MappabilityRatioResult>("mappabilityRatio", { name: "other", op: "configure", mappabilityfigures: [] })));
    lines.push(`clean ${describe(mappabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(mappabilityRatio({ name: "main", op: "configure", mappabilityfigures: [840, 1000, 520] })));
    const g = gate({ question: "finish mappability-ratio?" });
    const status = mappabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
