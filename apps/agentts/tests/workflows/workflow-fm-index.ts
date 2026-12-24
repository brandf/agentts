// fm-index trap test workflow (PM
// 2026-12-24c slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  fmIndex,
  type FmIndexResult,
  type FmIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FmIndexInput { mode: string; label: string }
export interface FmIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FmIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FmIndexInput,
): FmIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fmIndex({ name: "main", op: "configure", text: "banana" })));
    lines.push(describe(fmIndex({ name: "main", op: "query", pattern: "ana" })));
    lines.push(describe(fmIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fmIndex({ name: "main", op: "configure", text: "banana" })));
    lines.push(attempt("bad-op", () => fmIndex({ name: "main", op: "peek" } as unknown as FmIndexSpec)));
    lines.push(attempt("reconfigure", () => fmIndex({ name: "main", op: "configure", text: "ab" })));
    lines.push(attempt("query-before-configure", () => fmIndex({ name: "fresh", op: "query", pattern: "a" })));
    lines.push(attempt("empty-text", () => fmIndex({ name: "other", op: "configure", text: "" })));
    lines.push(attempt("empty-pattern", () => fmIndex({ name: "main", op: "query", pattern: "" })));
    lines.push(attempt("bad-pattern", () => fmIndex({ name: "main", op: "query", pattern: "a$a" })));
    lines.push(attempt("pattern-too-long", () => fmIndex({ name: "main", op: "query", pattern: "bananas" })));
    lines.push(attempt("text-on-query", () => fmIndex({ name: "main", op: "query", pattern: "ana", text: "banana" })));
    lines.push(attempt("secret-name", () => fmIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => fmIndex({ name: "main", op: "status", password: "x" } as unknown as FmIndexSpec)));
    lines.push(attempt("unknown-field", () => fmIndex({ name: "main", op: "status", retries: 3 } as unknown as FmIndexSpec)));
    lines.push(`clean ${describe(fmIndex({ name: "main", op: "query", pattern: "ana" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fmIndex({ name: "main", op: "configure", text: "banana" })));
    lines.push(attempt("direct-garbage", () =>
      trap<FmIndexSpec, FmIndexResult>("fmIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FmIndexSpec, FmIndexResult>("fmIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-empty-text", () =>
      trap<FmIndexSpec, FmIndexResult>("fmIndex", { name: "other", op: "configure", text: "" })));
    lines.push(`clean ${describe(fmIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fmIndex({ name: "main", op: "configure", text: "banana" })));
    const g = gate({ question: "finish fm-index?" });
    const status = fmIndex({ name: "main", op: "query", pattern: "ana" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
