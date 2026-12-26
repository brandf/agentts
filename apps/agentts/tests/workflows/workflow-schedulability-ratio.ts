// schedulability-ratio trap test workflow (sequence 2026-12-25bg slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  schedulabilityRatio,
  type SchedulabilityRatioResult,
  type SchedulabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SchedulabilityRatioInput { mode: string; label: string }
export interface SchedulabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SchedulabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SchedulabilityRatioInput,
): SchedulabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(schedulabilityRatio({ name: "main", op: "configure", schedulabilityfigures: [860, 1000, 640] })));
    lines.push(describe(schedulabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(schedulabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(schedulabilityRatio({ name: "main", op: "configure", schedulabilityfigures: [860, 1000, 640] })));
    lines.push(attempt("bad-op", () => schedulabilityRatio({ name: "main", op: "peek" } as unknown as SchedulabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => schedulabilityRatio({ name: "main", op: "configure", schedulabilityfigures: [860, 1000, 640] })));
    lines.push(attempt("query-before-configure", () => schedulabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-schedulabilityfigures", () => schedulabilityRatio({ name: "other", op: "configure", schedulabilityfigures: [] } as unknown as SchedulabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => schedulabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SchedulabilityRatioSpec)));
    lines.push(attempt("schedulabilityfigures-on-query", () => schedulabilityRatio({ name: "main", op: "query", schedulabilityfigures: [860, 1000, 640], probe: 1 } as unknown as SchedulabilityRatioSpec)));
    lines.push(attempt("secret-name", () => schedulabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => schedulabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SchedulabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => schedulabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SchedulabilityRatioSpec)));
    lines.push(`clean ${describe(schedulabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(schedulabilityRatio({ name: "main", op: "configure", schedulabilityfigures: [860, 1000, 640] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SchedulabilityRatioSpec, SchedulabilityRatioResult>("schedulabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SchedulabilityRatioSpec, SchedulabilityRatioResult>("schedulabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-schedulabilityfigures", () =>
      trap<SchedulabilityRatioSpec, SchedulabilityRatioResult>("schedulabilityRatio", { name: "other", op: "configure", schedulabilityfigures: [] })));
    lines.push(`clean ${describe(schedulabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(schedulabilityRatio({ name: "main", op: "configure", schedulabilityfigures: [860, 1000, 640] })));
    const g = gate({ question: "finish schedulability-ratio?" });
    const status = schedulabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
