// modigliani-performance trap test workflow (sequence 2026-12-25ac slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  modiglianiPerformance,
  type ModiglianiPerformanceResult,
  type ModiglianiPerformanceSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ModiglianiPerformanceInput { mode: string; label: string }
export interface ModiglianiPerformanceOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ModiglianiPerformanceResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ModiglianiPerformanceInput,
): ModiglianiPerformanceOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(modiglianiPerformance({ name: "main", op: "configure", benchmarkrisk: [0.03, 0.5, 0.2] })));
    lines.push(describe(modiglianiPerformance({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(modiglianiPerformance({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(modiglianiPerformance({ name: "main", op: "configure", benchmarkrisk: [0.03, 0.5, 0.2] })));
    lines.push(attempt("bad-op", () => modiglianiPerformance({ name: "main", op: "peek" } as unknown as ModiglianiPerformanceSpec)));
    lines.push(attempt("reconfigure", () => modiglianiPerformance({ name: "main", op: "configure", benchmarkrisk: [0.03, 0.5, 0.2] })));
    lines.push(attempt("query-before-configure", () => modiglianiPerformance({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-benchmarkrisk", () => modiglianiPerformance({ name: "other", op: "configure", benchmarkrisk: [] } as unknown as ModiglianiPerformanceSpec)));
    lines.push(attempt("bad-probe", () => modiglianiPerformance({ name: "main", op: "query", probe: 0 } as unknown as ModiglianiPerformanceSpec)));
    lines.push(attempt("benchmarkrisk-on-query", () => modiglianiPerformance({ name: "main", op: "query", benchmarkrisk: [0.03, 0.5, 0.2], probe: 1 } as unknown as ModiglianiPerformanceSpec)));
    lines.push(attempt("secret-name", () => modiglianiPerformance({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => modiglianiPerformance({ name: "main", op: "status", password: "x" } as unknown as ModiglianiPerformanceSpec)));
    lines.push(attempt("unknown-field", () => modiglianiPerformance({ name: "main", op: "status", retries: 3 } as unknown as ModiglianiPerformanceSpec)));
    lines.push(`clean ${describe(modiglianiPerformance({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(modiglianiPerformance({ name: "main", op: "configure", benchmarkrisk: [0.03, 0.5, 0.2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ModiglianiPerformanceSpec, ModiglianiPerformanceResult>("modiglianiPerformance", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ModiglianiPerformanceSpec, ModiglianiPerformanceResult>("modiglianiPerformance", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-benchmarkrisk", () =>
      trap<ModiglianiPerformanceSpec, ModiglianiPerformanceResult>("modiglianiPerformance", { name: "other", op: "configure", benchmarkrisk: [] })));
    lines.push(`clean ${describe(modiglianiPerformance({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(modiglianiPerformance({ name: "main", op: "configure", benchmarkrisk: [0.03, 0.5, 0.2] })));
    const g = gate({ question: "finish modigliani-performance?" });
    const status = modiglianiPerformance({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
