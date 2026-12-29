// incremental-var trap test workflow (sequence 2026-12-29i slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  incrementalVar,
  type IncrementalVarResult,
  type IncrementalVarSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface IncrementalVarInput { mode: string; label: string }
export interface IncrementalVarOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: IncrementalVarResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: IncrementalVarInput,
): IncrementalVarOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(incrementalVar({ name: "main", op: "configure", incvarfigures: [0.24, 3] })));
    lines.push(describe(incrementalVar({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(incrementalVar({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(incrementalVar({ name: "main", op: "configure", incvarfigures: [0.24, 3] })));
    lines.push(attempt("bad-op", () => incrementalVar({ name: "main", op: "peek" } as unknown as IncrementalVarSpec)));
    lines.push(attempt("reconfigure", () => incrementalVar({ name: "main", op: "configure", incvarfigures: [0.24, 3] })));
    lines.push(attempt("query-before-configure", () => incrementalVar({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-incvarfigures", () => incrementalVar({ name: "other", op: "configure", incvarfigures: [] } as unknown as IncrementalVarSpec)));
    lines.push(attempt("bad-probe", () => incrementalVar({ name: "main", op: "query", probe: 0 } as unknown as IncrementalVarSpec)));
    lines.push(attempt("incvarfigures-on-query", () => incrementalVar({ name: "main", op: "query", incvarfigures: [0.24, 3], probe: 1 } as unknown as IncrementalVarSpec)));
    lines.push(attempt("secret-name", () => incrementalVar({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => incrementalVar({ name: "main", op: "status", password: "x" } as unknown as IncrementalVarSpec)));
    lines.push(attempt("unknown-field", () => incrementalVar({ name: "main", op: "status", retries: 3 } as unknown as IncrementalVarSpec)));
    lines.push(`clean ${describe(incrementalVar({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(incrementalVar({ name: "main", op: "configure", incvarfigures: [0.24, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<IncrementalVarSpec, IncrementalVarResult>("incrementalVar", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<IncrementalVarSpec, IncrementalVarResult>("incrementalVar", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-incvarfigures", () =>
      trap<IncrementalVarSpec, IncrementalVarResult>("incrementalVar", { name: "other", op: "configure", incvarfigures: [] })));
    lines.push(`clean ${describe(incrementalVar({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(incrementalVar({ name: "main", op: "configure", incvarfigures: [0.24, 3] })));
    const g = gate({ question: "finish incremental-var?" });
    const status = incrementalVar({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
