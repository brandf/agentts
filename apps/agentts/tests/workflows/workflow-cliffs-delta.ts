// cliffs-delta trap test workflow (PM 2026-12-24y slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cliffsDelta,
  type CliffsDeltaResult,
  type CliffsDeltaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CliffsDeltaInput { mode: string; label: string }
export interface CliffsDeltaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CliffsDeltaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CliffsDeltaInput,
): CliffsDeltaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cliffsDelta({ name: "main", op: "configure", groupA: [1, 4, 6, 8], groupB: [5, 7, 9, 10, 12] })));
    lines.push(describe(cliffsDelta({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cliffsDelta({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cliffsDelta({ name: "main", op: "configure", groupA: [1, 4, 6, 8], groupB: [5, 7, 9, 10, 12] })));
    lines.push(attempt("bad-op", () => cliffsDelta({ name: "main", op: "peek" } as unknown as CliffsDeltaSpec)));
    lines.push(attempt("reconfigure", () => cliffsDelta({ name: "main", op: "configure", groupA: [1, 4, 6, 8], groupB: [5, 7, 9, 10, 12] })));
    lines.push(attempt("query-before-configure", () => cliffsDelta({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => cliffsDelta({ name: "other", op: "configure", groupA: [1], groupB: [5, 7, 9, 10, 12] } as unknown as CliffsDeltaSpec)));
    lines.push(attempt("bad-groupB", () => cliffsDelta({ name: "other", op: "configure", groupA: [1, 4, 6, 8], groupB: [5] } as unknown as CliffsDeltaSpec)));
    lines.push(attempt("bad-probe", () => cliffsDelta({ name: "main", op: "query", probe: 0 } as unknown as CliffsDeltaSpec)));
    lines.push(attempt("groupA-on-query", () => cliffsDelta({ name: "main", op: "query", groupA: [1, 4, 6, 8], probe: 1 } as unknown as CliffsDeltaSpec)));
    lines.push(attempt("secret-name", () => cliffsDelta({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cliffsDelta({ name: "main", op: "status", password: "x" } as unknown as CliffsDeltaSpec)));
    lines.push(attempt("unknown-field", () => cliffsDelta({ name: "main", op: "status", retries: 3 } as unknown as CliffsDeltaSpec)));
    lines.push(`clean ${describe(cliffsDelta({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cliffsDelta({ name: "main", op: "configure", groupA: [1, 4, 6, 8], groupB: [5, 7, 9, 10, 12] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CliffsDeltaSpec, CliffsDeltaResult>("cliffsDelta", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CliffsDeltaSpec, CliffsDeltaResult>("cliffsDelta", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groupB", () =>
      trap<CliffsDeltaSpec, CliffsDeltaResult>("cliffsDelta", { name: "other", op: "configure", groupA: [1, 4, 6, 8], groupB: [5] })));
    lines.push(`clean ${describe(cliffsDelta({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cliffsDelta({ name: "main", op: "configure", groupA: [1, 4, 6, 8], groupB: [5, 7, 9, 10, 12] })));
    const g = gate({ question: "finish cliffs-delta?" });
    const status = cliffsDelta({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
