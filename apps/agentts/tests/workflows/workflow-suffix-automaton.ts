// suffix-automaton trap test workflow (PM
// 2026-12-24b slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  suffixAutomaton,
  type SuffixAutomatonResult,
  type SuffixAutomatonSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SuffixAutomatonInput { mode: string; label: string }
export interface SuffixAutomatonOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SuffixAutomatonResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SuffixAutomatonInput,
): SuffixAutomatonOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(suffixAutomaton({ name: "main", op: "configure", text: "banana" })));
    lines.push(describe(suffixAutomaton({ name: "main", op: "query", pattern: "ana" })));
    lines.push(describe(suffixAutomaton({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(suffixAutomaton({ name: "main", op: "configure", text: "banana" })));
    lines.push(attempt("bad-op", () => suffixAutomaton({ name: "main", op: "peek" } as unknown as SuffixAutomatonSpec)));
    lines.push(attempt("reconfigure", () => suffixAutomaton({ name: "main", op: "configure", text: "abc" })));
    lines.push(attempt("query-before-configure", () => suffixAutomaton({ name: "fresh", op: "query", pattern: "a" })));
    lines.push(attempt("empty-text", () => suffixAutomaton({ name: "other", op: "configure", text: "" })));
    lines.push(attempt("bad-text", () => suffixAutomaton({ name: "other", op: "configure", text: "Banana" })));
    lines.push(attempt("empty-pattern", () => suffixAutomaton({ name: "main", op: "query", pattern: "" })));
    lines.push(attempt("pattern-on-configure", () => suffixAutomaton({ name: "other", op: "configure", text: "abc", pattern: "a" })));
    lines.push(attempt("text-on-query", () => suffixAutomaton({ name: "main", op: "query", pattern: "a", text: "abc" })));
    lines.push(attempt("secret-name", () => suffixAutomaton({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => suffixAutomaton({ name: "main", op: "status", password: "x" } as unknown as SuffixAutomatonSpec)));
    lines.push(attempt("unknown-field", () => suffixAutomaton({ name: "main", op: "status", retries: 3 } as unknown as SuffixAutomatonSpec)));
    lines.push(`clean ${describe(suffixAutomaton({ name: "main", op: "query", pattern: "ana" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(suffixAutomaton({ name: "main", op: "configure", text: "banana" })));
    lines.push(attempt("direct-garbage", () =>
      trap<SuffixAutomatonSpec, SuffixAutomatonResult>("suffixAutomaton", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SuffixAutomatonSpec, SuffixAutomatonResult>("suffixAutomaton", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-empty-text", () =>
      trap<SuffixAutomatonSpec, SuffixAutomatonResult>("suffixAutomaton", { name: "other", op: "configure", text: "" })));
    lines.push(`clean ${describe(suffixAutomaton({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(suffixAutomaton({ name: "main", op: "configure", text: "banana" })));
    const g = gate({ question: "finish suffix-automaton?" });
    const status = suffixAutomaton({ name: "main", op: "query", pattern: "ana" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
