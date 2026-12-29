// ulcer-performance-index trap test workflow (sequence 2026-12-29f slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  ulcerPerformanceIndex,
  type UlcerPerformanceIndexResult,
  type UlcerPerformanceIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UlcerPerformanceIndexInput { mode: string; label: string }
export interface UlcerPerformanceIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UlcerPerformanceIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: UlcerPerformanceIndexInput,
): UlcerPerformanceIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ulcerPerformanceIndex({ name: "main", op: "configure", ulcerfigures: [0.18, 0.09] })));
    lines.push(describe(ulcerPerformanceIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(ulcerPerformanceIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ulcerPerformanceIndex({ name: "main", op: "configure", ulcerfigures: [0.18, 0.09] })));
    lines.push(attempt("bad-op", () => ulcerPerformanceIndex({ name: "main", op: "peek" } as unknown as UlcerPerformanceIndexSpec)));
    lines.push(attempt("reconfigure", () => ulcerPerformanceIndex({ name: "main", op: "configure", ulcerfigures: [0.18, 0.09] })));
    lines.push(attempt("query-before-configure", () => ulcerPerformanceIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-ulcerfigures", () => ulcerPerformanceIndex({ name: "other", op: "configure", ulcerfigures: [] } as unknown as UlcerPerformanceIndexSpec)));
    lines.push(attempt("bad-probe", () => ulcerPerformanceIndex({ name: "main", op: "query", probe: 0 } as unknown as UlcerPerformanceIndexSpec)));
    lines.push(attempt("ulcerfigures-on-query", () => ulcerPerformanceIndex({ name: "main", op: "query", ulcerfigures: [0.18, 0.09], probe: 1 } as unknown as UlcerPerformanceIndexSpec)));
    lines.push(attempt("secret-name", () => ulcerPerformanceIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ulcerPerformanceIndex({ name: "main", op: "status", password: "x" } as unknown as UlcerPerformanceIndexSpec)));
    lines.push(attempt("unknown-field", () => ulcerPerformanceIndex({ name: "main", op: "status", retries: 3 } as unknown as UlcerPerformanceIndexSpec)));
    lines.push(`clean ${describe(ulcerPerformanceIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ulcerPerformanceIndex({ name: "main", op: "configure", ulcerfigures: [0.18, 0.09] })));
    lines.push(attempt("direct-garbage", () =>
      trap<UlcerPerformanceIndexSpec, UlcerPerformanceIndexResult>("ulcerPerformanceIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UlcerPerformanceIndexSpec, UlcerPerformanceIndexResult>("ulcerPerformanceIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-ulcerfigures", () =>
      trap<UlcerPerformanceIndexSpec, UlcerPerformanceIndexResult>("ulcerPerformanceIndex", { name: "other", op: "configure", ulcerfigures: [] })));
    lines.push(`clean ${describe(ulcerPerformanceIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ulcerPerformanceIndex({ name: "main", op: "configure", ulcerfigures: [0.18, 0.09] })));
    const g = gate({ question: "finish ulcer-performance-index?" });
    const status = ulcerPerformanceIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
