// parallelizability-ratio trap test workflow (sequence 2026-12-25bg slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  parallelizabilityRatio,
  type ParallelizabilityRatioResult,
  type ParallelizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ParallelizabilityRatioInput { mode: string; label: string }
export interface ParallelizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ParallelizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ParallelizabilityRatioInput,
): ParallelizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(parallelizabilityRatio({ name: "main", op: "configure", parallelizabilityfigures: [650, 1000, 420] })));
    lines.push(describe(parallelizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(parallelizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(parallelizabilityRatio({ name: "main", op: "configure", parallelizabilityfigures: [650, 1000, 420] })));
    lines.push(attempt("bad-op", () => parallelizabilityRatio({ name: "main", op: "peek" } as unknown as ParallelizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => parallelizabilityRatio({ name: "main", op: "configure", parallelizabilityfigures: [650, 1000, 420] })));
    lines.push(attempt("query-before-configure", () => parallelizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-parallelizabilityfigures", () => parallelizabilityRatio({ name: "other", op: "configure", parallelizabilityfigures: [] } as unknown as ParallelizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => parallelizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ParallelizabilityRatioSpec)));
    lines.push(attempt("parallelizabilityfigures-on-query", () => parallelizabilityRatio({ name: "main", op: "query", parallelizabilityfigures: [650, 1000, 420], probe: 1 } as unknown as ParallelizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => parallelizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => parallelizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ParallelizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => parallelizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ParallelizabilityRatioSpec)));
    lines.push(`clean ${describe(parallelizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(parallelizabilityRatio({ name: "main", op: "configure", parallelizabilityfigures: [650, 1000, 420] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ParallelizabilityRatioSpec, ParallelizabilityRatioResult>("parallelizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ParallelizabilityRatioSpec, ParallelizabilityRatioResult>("parallelizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-parallelizabilityfigures", () =>
      trap<ParallelizabilityRatioSpec, ParallelizabilityRatioResult>("parallelizabilityRatio", { name: "other", op: "configure", parallelizabilityfigures: [] })));
    lines.push(`clean ${describe(parallelizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(parallelizabilityRatio({ name: "main", op: "configure", parallelizabilityfigures: [650, 1000, 420] })));
    const g = gate({ question: "finish parallelizability-ratio?" });
    const status = parallelizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
