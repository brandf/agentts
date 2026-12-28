// microfilmability-ratio trap test workflow (sequence 2026-12-25cw slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  microfilmabilityRatio,
  type MicrofilmabilityRatioResult,
  type MicrofilmabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MicrofilmabilityRatioInput { mode: string; label: string }
export interface MicrofilmabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MicrofilmabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MicrofilmabilityRatioInput,
): MicrofilmabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(microfilmabilityRatio({ name: "main", op: "configure", microfilmabilityfigures: [480, 1000, 190] })));
    lines.push(describe(microfilmabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(microfilmabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(microfilmabilityRatio({ name: "main", op: "configure", microfilmabilityfigures: [480, 1000, 190] })));
    lines.push(attempt("bad-op", () => microfilmabilityRatio({ name: "main", op: "peek" } as unknown as MicrofilmabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => microfilmabilityRatio({ name: "main", op: "configure", microfilmabilityfigures: [480, 1000, 190] })));
    lines.push(attempt("query-before-configure", () => microfilmabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-microfilmabilityfigures", () => microfilmabilityRatio({ name: "other", op: "configure", microfilmabilityfigures: [] } as unknown as MicrofilmabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => microfilmabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MicrofilmabilityRatioSpec)));
    lines.push(attempt("microfilmabilityfigures-on-query", () => microfilmabilityRatio({ name: "main", op: "query", microfilmabilityfigures: [480, 1000, 190], probe: 1 } as unknown as MicrofilmabilityRatioSpec)));
    lines.push(attempt("secret-name", () => microfilmabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => microfilmabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MicrofilmabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => microfilmabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MicrofilmabilityRatioSpec)));
    lines.push(`clean ${describe(microfilmabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(microfilmabilityRatio({ name: "main", op: "configure", microfilmabilityfigures: [480, 1000, 190] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MicrofilmabilityRatioSpec, MicrofilmabilityRatioResult>("microfilmabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MicrofilmabilityRatioSpec, MicrofilmabilityRatioResult>("microfilmabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-microfilmabilityfigures", () =>
      trap<MicrofilmabilityRatioSpec, MicrofilmabilityRatioResult>("microfilmabilityRatio", { name: "other", op: "configure", microfilmabilityfigures: [] })));
    lines.push(`clean ${describe(microfilmabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(microfilmabilityRatio({ name: "main", op: "configure", microfilmabilityfigures: [480, 1000, 190] })));
    const g = gate({ question: "finish microfilmability-ratio?" });
    const status = microfilmabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
