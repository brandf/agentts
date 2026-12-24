// suffix-array trap test workflow (PM
// 2026-12-23r slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  suffixArray,
  type SuffixArrayResult,
  type SuffixArraySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SuffixArrayInput { mode: string; label: string }
export interface SuffixArrayOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SuffixArrayResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:suffixes=${r.suffixes.join(";") || "-"}:searches=${r.searches.join(";") || "-"}`;
}

export default function run(
  input: SuffixArrayInput,
): SuffixArrayOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(suffixArray({ name: "idx", op: "configure", text: "banana" })));
    lines.push(describe(suffixArray({ name: "idx", op: "search", pattern: "ana" })));
    lines.push(describe(suffixArray({ name: "idx", op: "search", pattern: "na" })));
    lines.push(describe(suffixArray({ name: "idx", op: "search", pattern: "x" })));
    lines.push(describe(suffixArray({ name: "idx", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(suffixArray({ name: "idx", op: "configure", text: "banana" })));
    lines.push(attempt("bad-op", () => suffixArray({ name: "idx", op: "peek" } as unknown as SuffixArraySpec)));
    lines.push(attempt("reconfigure", () => suffixArray({ name: "idx", op: "configure", text: "ananas" })));
    lines.push(attempt("search-before-configure", () => suffixArray({ name: "fresh", op: "search", pattern: "ana" })));
    lines.push(attempt("empty-pattern", () => suffixArray({ name: "idx", op: "search", pattern: "" })));
    lines.push(attempt("bad-charset-pattern", () => suffixArray({ name: "idx", op: "search", pattern: "a b" })));
    lines.push(attempt("text-on-search", () => suffixArray({ name: "idx", op: "search", pattern: "ana", text: "banana" })));
    lines.push(attempt("secret-name", () => suffixArray({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => suffixArray({ name: "idx", op: "status", password: "x" } as unknown as SuffixArraySpec)));
    lines.push(attempt("unknown-field", () => suffixArray({ name: "idx", op: "status", retries: 3 } as unknown as SuffixArraySpec)));
    lines.push(`clean ${describe(suffixArray({ name: "idx", op: "search", pattern: "ana" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(suffixArray({ name: "idx", op: "configure", text: "banana" })));
    lines.push(attempt("direct-garbage", () =>
      trap<SuffixArraySpec, SuffixArrayResult>("suffixArray", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SuffixArraySpec, SuffixArrayResult>("suffixArray", { name: "idx", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-pattern-garbage", () =>
      trap<SuffixArraySpec, SuffixArrayResult>("suffixArray", { name: "idx", op: "search", pattern: 42 })));
    lines.push(`clean ${describe(suffixArray({ name: "idx", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(suffixArray({ name: "idx", op: "configure", text: "banana" })));
    lines.push(describe(suffixArray({ name: "idx", op: "search", pattern: "na" })));
    const g = gate({ question: "finish suffix-array?" });
    const status = suffixArray({ name: "idx", op: "search", pattern: "ana" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
