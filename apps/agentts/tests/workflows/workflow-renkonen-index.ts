// renkonen-index trap test workflow (PM 2026-12-25r slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  renkonenIndex,
  type RenkonenIndexResult,
  type RenkonenIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RenkonenIndexInput { mode: string; label: string }
export interface RenkonenIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RenkonenIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RenkonenIndexInput,
): RenkonenIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(renkonenIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [50, 25, 15, 10] })));
    lines.push(describe(renkonenIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(renkonenIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(renkonenIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [50, 25, 15, 10] })));
    lines.push(attempt("bad-op", () => renkonenIndex({ name: "main", op: "peek" } as unknown as RenkonenIndexSpec)));
    lines.push(attempt("reconfigure", () => renkonenIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [50, 25, 15, 10] })));
    lines.push(attempt("query-before-configure", () => renkonenIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => renkonenIndex({ name: "other", op: "configure", groupA: [], groupB: [50, 25, 15, 10] } as unknown as RenkonenIndexSpec)));
    lines.push(attempt("bad-groupB", () => renkonenIndex({ name: "other", op: "configure", groupA: [10, 20, 30, 40], groupB: [] } as unknown as RenkonenIndexSpec)));
    lines.push(attempt("bad-probe", () => renkonenIndex({ name: "main", op: "query", probe: 0 } as unknown as RenkonenIndexSpec)));
    lines.push(attempt("groupA-on-query", () => renkonenIndex({ name: "main", op: "query", groupA: [10, 20, 30, 40], probe: 1 } as unknown as RenkonenIndexSpec)));
    lines.push(attempt("secret-name", () => renkonenIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => renkonenIndex({ name: "main", op: "status", password: "x" } as unknown as RenkonenIndexSpec)));
    lines.push(attempt("unknown-field", () => renkonenIndex({ name: "main", op: "status", retries: 3 } as unknown as RenkonenIndexSpec)));
    lines.push(`clean ${describe(renkonenIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(renkonenIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [50, 25, 15, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RenkonenIndexSpec, RenkonenIndexResult>("renkonenIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RenkonenIndexSpec, RenkonenIndexResult>("renkonenIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groupB", () =>
      trap<RenkonenIndexSpec, RenkonenIndexResult>("renkonenIndex", { name: "other", op: "configure", groupA: [10, 20, 30, 40], groupB: [] })));
    lines.push(`clean ${describe(renkonenIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(renkonenIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [50, 25, 15, 10] })));
    const g = gate({ question: "finish renkonen-index?" });
    const status = renkonenIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
