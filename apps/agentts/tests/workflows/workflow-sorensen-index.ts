// sorensen-index trap test workflow (PM 2026-12-25r slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sorensenIndex,
  type SorensenIndexResult,
  type SorensenIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SorensenIndexInput { mode: string; label: string }
export interface SorensenIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SorensenIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SorensenIndexInput,
): SorensenIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sorensenIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [40, 30, 20, 10] })));
    lines.push(describe(sorensenIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sorensenIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sorensenIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [40, 30, 20, 10] })));
    lines.push(attempt("bad-op", () => sorensenIndex({ name: "main", op: "peek" } as unknown as SorensenIndexSpec)));
    lines.push(attempt("reconfigure", () => sorensenIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [40, 30, 20, 10] })));
    lines.push(attempt("query-before-configure", () => sorensenIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => sorensenIndex({ name: "other", op: "configure", groupA: [], groupB: [40, 30, 20, 10] } as unknown as SorensenIndexSpec)));
    lines.push(attempt("bad-groupB", () => sorensenIndex({ name: "other", op: "configure", groupA: [10, 20, 30, 40], groupB: [] } as unknown as SorensenIndexSpec)));
    lines.push(attempt("bad-probe", () => sorensenIndex({ name: "main", op: "query", probe: 0 } as unknown as SorensenIndexSpec)));
    lines.push(attempt("groupA-on-query", () => sorensenIndex({ name: "main", op: "query", groupA: [10, 20, 30, 40], probe: 1 } as unknown as SorensenIndexSpec)));
    lines.push(attempt("secret-name", () => sorensenIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sorensenIndex({ name: "main", op: "status", password: "x" } as unknown as SorensenIndexSpec)));
    lines.push(attempt("unknown-field", () => sorensenIndex({ name: "main", op: "status", retries: 3 } as unknown as SorensenIndexSpec)));
    lines.push(`clean ${describe(sorensenIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sorensenIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [40, 30, 20, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SorensenIndexSpec, SorensenIndexResult>("sorensenIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SorensenIndexSpec, SorensenIndexResult>("sorensenIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groupB", () =>
      trap<SorensenIndexSpec, SorensenIndexResult>("sorensenIndex", { name: "other", op: "configure", groupA: [10, 20, 30, 40], groupB: [] })));
    lines.push(`clean ${describe(sorensenIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sorensenIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [40, 30, 20, 10] })));
    const g = gate({ question: "finish sorensen-index?" });
    const status = sorensenIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
