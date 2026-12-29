// delta-normal-var trap test workflow (sequence 2026-12-29i slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deltaNormalVar,
  type DeltaNormalVarResult,
  type DeltaNormalVarSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeltaNormalVarInput { mode: string; label: string }
export interface DeltaNormalVarOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeltaNormalVarResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeltaNormalVarInput,
): DeltaNormalVarOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deltaNormalVar({ name: "main", op: "configure", dnvarfigures: [0.56, 4] })));
    lines.push(describe(deltaNormalVar({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(deltaNormalVar({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deltaNormalVar({ name: "main", op: "configure", dnvarfigures: [0.56, 4] })));
    lines.push(attempt("bad-op", () => deltaNormalVar({ name: "main", op: "peek" } as unknown as DeltaNormalVarSpec)));
    lines.push(attempt("reconfigure", () => deltaNormalVar({ name: "main", op: "configure", dnvarfigures: [0.56, 4] })));
    lines.push(attempt("query-before-configure", () => deltaNormalVar({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-dnvarfigures", () => deltaNormalVar({ name: "other", op: "configure", dnvarfigures: [] } as unknown as DeltaNormalVarSpec)));
    lines.push(attempt("bad-probe", () => deltaNormalVar({ name: "main", op: "query", probe: 0 } as unknown as DeltaNormalVarSpec)));
    lines.push(attempt("dnvarfigures-on-query", () => deltaNormalVar({ name: "main", op: "query", dnvarfigures: [0.56, 4], probe: 1 } as unknown as DeltaNormalVarSpec)));
    lines.push(attempt("secret-name", () => deltaNormalVar({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deltaNormalVar({ name: "main", op: "status", password: "x" } as unknown as DeltaNormalVarSpec)));
    lines.push(attempt("unknown-field", () => deltaNormalVar({ name: "main", op: "status", retries: 3 } as unknown as DeltaNormalVarSpec)));
    lines.push(`clean ${describe(deltaNormalVar({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deltaNormalVar({ name: "main", op: "configure", dnvarfigures: [0.56, 4] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeltaNormalVarSpec, DeltaNormalVarResult>("deltaNormalVar", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeltaNormalVarSpec, DeltaNormalVarResult>("deltaNormalVar", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dnvarfigures", () =>
      trap<DeltaNormalVarSpec, DeltaNormalVarResult>("deltaNormalVar", { name: "other", op: "configure", dnvarfigures: [] })));
    lines.push(`clean ${describe(deltaNormalVar({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deltaNormalVar({ name: "main", op: "configure", dnvarfigures: [0.56, 4] })));
    const g = gate({ question: "finish delta-normal-var?" });
    const status = deltaNormalVar({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
