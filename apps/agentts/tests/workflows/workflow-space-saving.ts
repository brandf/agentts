// space-saving trap test workflow (PM
// 2026-12-24a slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  spaceSaving,
  type SpaceSavingResult,
  type SpaceSavingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SpaceSavingInput { mode: string; label: string }
export interface SpaceSavingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SpaceSavingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SpaceSavingInput,
): SpaceSavingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(spaceSaving({ name: "main", op: "configure", events: ["a", "b", "a", "c", "a", "b", "d", "a", "b", "e", "a", "c", "a", "b"], counters: 3 })));
    lines.push(describe(spaceSaving({ name: "main", op: "query", k: 2 })));
    lines.push(describe(spaceSaving({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(spaceSaving({ name: "main", op: "configure", events: ["a", "b", "a", "c", "a", "b", "d", "a", "b", "e", "a", "c", "a", "b"], counters: 3 })));
    lines.push(attempt("bad-op", () => spaceSaving({ name: "main", op: "peek" } as unknown as SpaceSavingSpec)));
    lines.push(attempt("reconfigure", () => spaceSaving({ name: "main", op: "configure", events: ["a"], counters: 2 })));
    lines.push(attempt("query-before-configure", () => spaceSaving({ name: "fresh", op: "query", k: 1 })));
    lines.push(attempt("bad-k", () => spaceSaving({ name: "main", op: "query", k: 9 })));
    lines.push(attempt("empty-events", () => spaceSaving({ name: "other", op: "configure", events: [], counters: 3 })));
    lines.push(attempt("bad-counters", () => spaceSaving({ name: "other", op: "configure", events: ["a"], counters: 0 })));
    lines.push(attempt("events-on-query", () => spaceSaving({ name: "main", op: "query", k: 1, events: ["a"] })));
    lines.push(attempt("secret-name", () => spaceSaving({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => spaceSaving({ name: "main", op: "status", password: "x" } as unknown as SpaceSavingSpec)));
    lines.push(attempt("unknown-field", () => spaceSaving({ name: "main", op: "status", retries: 3 } as unknown as SpaceSavingSpec)));
    lines.push(`clean ${describe(spaceSaving({ name: "main", op: "query", k: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(spaceSaving({ name: "main", op: "configure", events: ["a", "b", "a", "c", "a", "b", "d", "a", "b", "e", "a", "c", "a", "b"], counters: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<SpaceSavingSpec, SpaceSavingResult>("spaceSaving", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SpaceSavingSpec, SpaceSavingResult>("spaceSaving", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-k", () =>
      trap<SpaceSavingSpec, SpaceSavingResult>("spaceSaving", { name: "main", op: "query", k: 9 })));
    lines.push(`clean ${describe(spaceSaving({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(spaceSaving({ name: "main", op: "configure", events: ["a", "b", "a", "c", "a", "b", "d", "a", "b", "e", "a", "c", "a", "b"], counters: 3 })));
    const g = gate({ question: "finish space-saving?" });
    const status = spaceSaving({ name: "main", op: "query", k: 2 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
