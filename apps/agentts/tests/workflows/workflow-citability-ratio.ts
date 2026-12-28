// citability-ratio trap test workflow (sequence 2026-12-25ct slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  citabilityRatio,
  type CitabilityRatioResult,
  type CitabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CitabilityRatioInput { mode: string; label: string }
export interface CitabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CitabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CitabilityRatioInput,
): CitabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(citabilityRatio({ name: "main", op: "configure", citabilityfigures: [860, 1000, 540] })));
    lines.push(describe(citabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(citabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(citabilityRatio({ name: "main", op: "configure", citabilityfigures: [860, 1000, 540] })));
    lines.push(attempt("bad-op", () => citabilityRatio({ name: "main", op: "peek" } as unknown as CitabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => citabilityRatio({ name: "main", op: "configure", citabilityfigures: [860, 1000, 540] })));
    lines.push(attempt("query-before-configure", () => citabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-citabilityfigures", () => citabilityRatio({ name: "other", op: "configure", citabilityfigures: [] } as unknown as CitabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => citabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CitabilityRatioSpec)));
    lines.push(attempt("citabilityfigures-on-query", () => citabilityRatio({ name: "main", op: "query", citabilityfigures: [860, 1000, 540], probe: 1 } as unknown as CitabilityRatioSpec)));
    lines.push(attempt("secret-name", () => citabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => citabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CitabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => citabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CitabilityRatioSpec)));
    lines.push(`clean ${describe(citabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(citabilityRatio({ name: "main", op: "configure", citabilityfigures: [860, 1000, 540] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CitabilityRatioSpec, CitabilityRatioResult>("citabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CitabilityRatioSpec, CitabilityRatioResult>("citabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-citabilityfigures", () =>
      trap<CitabilityRatioSpec, CitabilityRatioResult>("citabilityRatio", { name: "other", op: "configure", citabilityfigures: [] })));
    lines.push(`clean ${describe(citabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(citabilityRatio({ name: "main", op: "configure", citabilityfigures: [860, 1000, 540] })));
    const g = gate({ question: "finish citability-ratio?" });
    const status = citabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
