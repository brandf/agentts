// chow-test trap test workflow (PM 2026-12-24x slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  chowTest,
  type ChowTestResult,
  type ChowTestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ChowTestInput { mode: string; label: string }
export interface ChowTestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ChowTestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ChowTestInput,
): ChowTestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(chowTest({ name: "main", op: "configure", inputs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], targets: [2, 4, 5, 7, 9, 13, 15, 16, 18, 20], breakpoint: 5, alpha: 0.05 })));
    lines.push(describe(chowTest({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(chowTest({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(chowTest({ name: "main", op: "configure", inputs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], targets: [2, 4, 5, 7, 9, 13, 15, 16, 18, 20], breakpoint: 5, alpha: 0.05 })));
    lines.push(attempt("bad-op", () => chowTest({ name: "main", op: "peek" } as unknown as ChowTestSpec)));
    lines.push(attempt("reconfigure", () => chowTest({ name: "main", op: "configure", inputs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], targets: [2, 4, 5, 7, 9, 13, 15, 16, 18, 20], breakpoint: 5, alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => chowTest({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-inputs", () => chowTest({ name: "other", op: "configure", inputs: [1, 2], targets: [2, 4, 5, 7, 9, 13, 15, 16, 18, 20], breakpoint: 5, alpha: 0.05 } as unknown as ChowTestSpec)));
    lines.push(attempt("bad-targets", () => chowTest({ name: "other", op: "configure", inputs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], targets: [2, 4], breakpoint: 5, alpha: 0.05 } as unknown as ChowTestSpec)));
    lines.push(attempt("bad-breakpoint", () => chowTest({ name: "other", op: "configure", inputs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], targets: [2, 4, 5, 7, 9, 13, 15, 16, 18, 20], breakpoint: 2, alpha: 0.05 } as unknown as ChowTestSpec)));
    lines.push(attempt("bad-alpha", () => chowTest({ name: "other", op: "configure", inputs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], targets: [2, 4, 5, 7, 9, 13, 15, 16, 18, 20], breakpoint: 5, alpha: 2 } as unknown as ChowTestSpec)));
    lines.push(attempt("bad-probe", () => chowTest({ name: "main", op: "query", probe: 0 } as unknown as ChowTestSpec)));
    lines.push(attempt("inputs-on-query", () => chowTest({ name: "main", op: "query", inputs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], probe: 1 } as unknown as ChowTestSpec)));
    lines.push(attempt("secret-name", () => chowTest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => chowTest({ name: "main", op: "status", password: "x" } as unknown as ChowTestSpec)));
    lines.push(attempt("unknown-field", () => chowTest({ name: "main", op: "status", retries: 3 } as unknown as ChowTestSpec)));
    lines.push(`clean ${describe(chowTest({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(chowTest({ name: "main", op: "configure", inputs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], targets: [2, 4, 5, 7, 9, 13, 15, 16, 18, 20], breakpoint: 5, alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ChowTestSpec, ChowTestResult>("chowTest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ChowTestSpec, ChowTestResult>("chowTest", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<ChowTestSpec, ChowTestResult>("chowTest", { name: "other", op: "configure", inputs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], targets: [2, 4, 5, 7, 9, 13, 15, 16, 18, 20], breakpoint: 5, alpha: 2 })));
    lines.push(`clean ${describe(chowTest({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(chowTest({ name: "main", op: "configure", inputs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], targets: [2, 4, 5, 7, 9, 13, 15, 16, 18, 20], breakpoint: 5, alpha: 0.05 })));
    const g = gate({ question: "finish chow-test?" });
    const status = chowTest({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
