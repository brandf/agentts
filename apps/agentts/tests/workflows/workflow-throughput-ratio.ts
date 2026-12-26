// throughput-ratio trap test workflow (sequence 2026-12-25ay slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  throughputRatio,
  type ThroughputRatioResult,
  type ThroughputRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ThroughputRatioInput { mode: string; label: string }
export interface ThroughputRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ThroughputRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ThroughputRatioInput,
): ThroughputRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(throughputRatio({ name: "main", op: "configure", throughputfigures: [760, 1000, 640] })));
    lines.push(describe(throughputRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(throughputRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(throughputRatio({ name: "main", op: "configure", throughputfigures: [760, 1000, 640] })));
    lines.push(attempt("bad-op", () => throughputRatio({ name: "main", op: "peek" } as unknown as ThroughputRatioSpec)));
    lines.push(attempt("reconfigure", () => throughputRatio({ name: "main", op: "configure", throughputfigures: [760, 1000, 640] })));
    lines.push(attempt("query-before-configure", () => throughputRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-throughputfigures", () => throughputRatio({ name: "other", op: "configure", throughputfigures: [] } as unknown as ThroughputRatioSpec)));
    lines.push(attempt("bad-probe", () => throughputRatio({ name: "main", op: "query", probe: 0 } as unknown as ThroughputRatioSpec)));
    lines.push(attempt("throughputfigures-on-query", () => throughputRatio({ name: "main", op: "query", throughputfigures: [760, 1000, 640], probe: 1 } as unknown as ThroughputRatioSpec)));
    lines.push(attempt("secret-name", () => throughputRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => throughputRatio({ name: "main", op: "status", password: "x" } as unknown as ThroughputRatioSpec)));
    lines.push(attempt("unknown-field", () => throughputRatio({ name: "main", op: "status", retries: 3 } as unknown as ThroughputRatioSpec)));
    lines.push(`clean ${describe(throughputRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(throughputRatio({ name: "main", op: "configure", throughputfigures: [760, 1000, 640] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ThroughputRatioSpec, ThroughputRatioResult>("throughputRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ThroughputRatioSpec, ThroughputRatioResult>("throughputRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-throughputfigures", () =>
      trap<ThroughputRatioSpec, ThroughputRatioResult>("throughputRatio", { name: "other", op: "configure", throughputfigures: [] })));
    lines.push(`clean ${describe(throughputRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(throughputRatio({ name: "main", op: "configure", throughputfigures: [760, 1000, 640] })));
    const g = gate({ question: "finish throughput-ratio?" });
    const status = throughputRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
