// mantel-haenszel trap test workflow (PM 2026-12-25g slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  mantelHaenszel,
  type MantelHaenszelResult,
  type MantelHaenszelSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MantelHaenszelInput { mode: string; label: string }
export interface MantelHaenszelOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MantelHaenszelResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MantelHaenszelInput,
): MantelHaenszelOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(mantelHaenszel({ name: "main", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] })));
    lines.push(describe(mantelHaenszel({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(mantelHaenszel({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(mantelHaenszel({ name: "main", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] })));
    lines.push(attempt("bad-op", () => mantelHaenszel({ name: "main", op: "peek" } as unknown as MantelHaenszelSpec)));
    lines.push(attempt("reconfigure", () => mantelHaenszel({ name: "main", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] })));
    lines.push(attempt("query-before-configure", () => mantelHaenszel({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-a", () => mantelHaenszel({ name: "other", op: "configure", a: [8], b: [2, 8], c: [4, 6], d: [6, 14] } as unknown as MantelHaenszelSpec)));
    lines.push(attempt("bad-b", () => mantelHaenszel({ name: "other", op: "configure", a: [8, 12], b: [2], c: [4, 6], d: [6, 14] } as unknown as MantelHaenszelSpec)));
    lines.push(attempt("bad-c", () => mantelHaenszel({ name: "other", op: "configure", a: [8, 12], b: [2, 8], c: [4], d: [6, 14] } as unknown as MantelHaenszelSpec)));
    lines.push(attempt("bad-d", () => mantelHaenszel({ name: "other", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6] } as unknown as MantelHaenszelSpec)));
    lines.push(attempt("bad-probe", () => mantelHaenszel({ name: "main", op: "query", probe: 0 } as unknown as MantelHaenszelSpec)));
    lines.push(attempt("a-on-query", () => mantelHaenszel({ name: "main", op: "query", a: [8, 12], probe: 1 } as unknown as MantelHaenszelSpec)));
    lines.push(attempt("secret-name", () => mantelHaenszel({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => mantelHaenszel({ name: "main", op: "status", password: "x" } as unknown as MantelHaenszelSpec)));
    lines.push(attempt("unknown-field", () => mantelHaenszel({ name: "main", op: "status", retries: 3 } as unknown as MantelHaenszelSpec)));
    lines.push(`clean ${describe(mantelHaenszel({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(mantelHaenszel({ name: "main", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MantelHaenszelSpec, MantelHaenszelResult>("mantelHaenszel", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MantelHaenszelSpec, MantelHaenszelResult>("mantelHaenszel", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-d", () =>
      trap<MantelHaenszelSpec, MantelHaenszelResult>("mantelHaenszel", { name: "other", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6] })));
    lines.push(`clean ${describe(mantelHaenszel({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(mantelHaenszel({ name: "main", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] })));
    const g = gate({ question: "finish mantel-haenszel?" });
    const status = mantelHaenszel({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
