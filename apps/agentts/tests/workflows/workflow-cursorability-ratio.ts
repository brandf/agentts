// cursorability-ratio trap test workflow (sequence 2026-12-25bu slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cursorabilityRatio,
  type CursorabilityRatioResult,
  type CursorabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CursorabilityRatioInput { mode: string; label: string }
export interface CursorabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CursorabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CursorabilityRatioInput,
): CursorabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cursorabilityRatio({ name: "main", op: "configure", cursorabilityfigures: [580, 1000, 310] })));
    lines.push(describe(cursorabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cursorabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cursorabilityRatio({ name: "main", op: "configure", cursorabilityfigures: [580, 1000, 310] })));
    lines.push(attempt("bad-op", () => cursorabilityRatio({ name: "main", op: "peek" } as unknown as CursorabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => cursorabilityRatio({ name: "main", op: "configure", cursorabilityfigures: [580, 1000, 310] })));
    lines.push(attempt("query-before-configure", () => cursorabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cursorabilityfigures", () => cursorabilityRatio({ name: "other", op: "configure", cursorabilityfigures: [] } as unknown as CursorabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => cursorabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CursorabilityRatioSpec)));
    lines.push(attempt("cursorabilityfigures-on-query", () => cursorabilityRatio({ name: "main", op: "query", cursorabilityfigures: [580, 1000, 310], probe: 1 } as unknown as CursorabilityRatioSpec)));
    lines.push(attempt("secret-name", () => cursorabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cursorabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CursorabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => cursorabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CursorabilityRatioSpec)));
    lines.push(`clean ${describe(cursorabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cursorabilityRatio({ name: "main", op: "configure", cursorabilityfigures: [580, 1000, 310] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CursorabilityRatioSpec, CursorabilityRatioResult>("cursorabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CursorabilityRatioSpec, CursorabilityRatioResult>("cursorabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cursorabilityfigures", () =>
      trap<CursorabilityRatioSpec, CursorabilityRatioResult>("cursorabilityRatio", { name: "other", op: "configure", cursorabilityfigures: [] })));
    lines.push(`clean ${describe(cursorabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cursorabilityRatio({ name: "main", op: "configure", cursorabilityfigures: [580, 1000, 310] })));
    const g = gate({ question: "finish cursorability-ratio?" });
    const status = cursorabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
