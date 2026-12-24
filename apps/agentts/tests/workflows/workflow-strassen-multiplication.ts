// strassen-multiplication trap test workflow (PM
// 2026-12-24j slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  strassenMultiplication,
  type StrassenMultiplicationResult,
  type StrassenMultiplicationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StrassenMultiplicationInput { mode: string; label: string }
export interface StrassenMultiplicationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: StrassenMultiplicationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: StrassenMultiplicationInput,
): StrassenMultiplicationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(strassenMultiplication({ name: "main", op: "configure", left: [[1, 2], [3, 4]], right: [[5, 6], [7, 8]] })));
    lines.push(describe(strassenMultiplication({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(strassenMultiplication({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(strassenMultiplication({ name: "main", op: "configure", left: [[1, 2], [3, 4]], right: [[5, 6], [7, 8]] })));
    lines.push(attempt("bad-op", () => strassenMultiplication({ name: "main", op: "peek" } as unknown as StrassenMultiplicationSpec)));
    lines.push(attempt("reconfigure", () => strassenMultiplication({ name: "main", op: "configure", left: [[1, 2], [3, 4]], right: [[5, 6], [7, 8]] })));
    lines.push(attempt("query-before-configure", () => strassenMultiplication({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-left", () => strassenMultiplication({ name: "other", op: "configure", left: [[1, 2], [3]], right: [[5, 6], [7, 8]] } as unknown as StrassenMultiplicationSpec)));
    lines.push(attempt("bad-right", () => strassenMultiplication({ name: "other", op: "configure", left: [[1, 2], [3, 4]], right: [[5, 6], [7]] } as unknown as StrassenMultiplicationSpec)));
    lines.push(attempt("dimension-mismatch", () => strassenMultiplication({ name: "other", op: "configure", left: [[1, 2], [3, 4]], right: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] } as unknown as StrassenMultiplicationSpec)));
    lines.push(attempt("non-power-of-two", () => strassenMultiplication({ name: "other", op: "configure", left: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], right: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] } as unknown as StrassenMultiplicationSpec)));
    lines.push(attempt("bad-probe", () => strassenMultiplication({ name: "main", op: "query", probe: 0 } as unknown as StrassenMultiplicationSpec)));
    lines.push(attempt("left-on-query", () => strassenMultiplication({ name: "main", op: "query", left: [[1, 2], [3, 4]], probe: 1 } as unknown as StrassenMultiplicationSpec)));
    lines.push(attempt("secret-name", () => strassenMultiplication({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => strassenMultiplication({ name: "main", op: "status", password: "x" } as unknown as StrassenMultiplicationSpec)));
    lines.push(attempt("unknown-field", () => strassenMultiplication({ name: "main", op: "status", retries: 3 } as unknown as StrassenMultiplicationSpec)));
    lines.push(`clean ${describe(strassenMultiplication({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(strassenMultiplication({ name: "main", op: "configure", left: [[1, 2], [3, 4]], right: [[5, 6], [7, 8]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<StrassenMultiplicationSpec, StrassenMultiplicationResult>("strassenMultiplication", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StrassenMultiplicationSpec, StrassenMultiplicationResult>("strassenMultiplication", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-non-power-of-two", () =>
      trap<StrassenMultiplicationSpec, StrassenMultiplicationResult>("strassenMultiplication", { name: "other", op: "configure", left: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], right: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] })));
    lines.push(`clean ${describe(strassenMultiplication({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(strassenMultiplication({ name: "main", op: "configure", left: [[1, 2], [3, 4]], right: [[5, 6], [7, 8]] })));
    const g = gate({ question: "finish strassen-multiplication?" });
    const status = strassenMultiplication({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
