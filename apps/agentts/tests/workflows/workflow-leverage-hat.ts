// leverage-hat trap test workflow (PM 2026-12-25b slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  leverageHat,
  type LeverageHatResult,
  type LeverageHatSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LeverageHatInput { mode: string; label: string }
export interface LeverageHatOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LeverageHatResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LeverageHatInput,
): LeverageHatOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(leverageHat({ name: "main", op: "configure", design: [[1, 0], [1, 1], [1, 2], [1, 3]] })));
    lines.push(describe(leverageHat({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(leverageHat({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(leverageHat({ name: "main", op: "configure", design: [[1, 0], [1, 1], [1, 2], [1, 3]] })));
    lines.push(attempt("bad-op", () => leverageHat({ name: "main", op: "peek" } as unknown as LeverageHatSpec)));
    lines.push(attempt("reconfigure", () => leverageHat({ name: "main", op: "configure", design: [[1, 0], [1, 1], [1, 2], [1, 3]] })));
    lines.push(attempt("query-before-configure", () => leverageHat({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-design", () => leverageHat({ name: "other", op: "configure", design: [[1, 0]] } as unknown as LeverageHatSpec)));
    lines.push(attempt("bad-probe", () => leverageHat({ name: "main", op: "query", probe: 0 } as unknown as LeverageHatSpec)));
    lines.push(attempt("design-on-query", () => leverageHat({ name: "main", op: "query", design: [[1, 0], [1, 1], [1, 2], [1, 3]], probe: 1 } as unknown as LeverageHatSpec)));
    lines.push(attempt("secret-name", () => leverageHat({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => leverageHat({ name: "main", op: "status", password: "x" } as unknown as LeverageHatSpec)));
    lines.push(attempt("unknown-field", () => leverageHat({ name: "main", op: "status", retries: 3 } as unknown as LeverageHatSpec)));
    lines.push(`clean ${describe(leverageHat({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(leverageHat({ name: "main", op: "configure", design: [[1, 0], [1, 1], [1, 2], [1, 3]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LeverageHatSpec, LeverageHatResult>("leverageHat", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LeverageHatSpec, LeverageHatResult>("leverageHat", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-design", () =>
      trap<LeverageHatSpec, LeverageHatResult>("leverageHat", { name: "other", op: "configure", design: [[1, 0]] })));
    lines.push(`clean ${describe(leverageHat({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(leverageHat({ name: "main", op: "configure", design: [[1, 0], [1, 1], [1, 2], [1, 3]] })));
    const g = gate({ question: "finish leverage-hat?" });
    const status = leverageHat({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
