// byte-pair-encoding trap test workflow (PM
// 2026-12-24c slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bytePairEncoding,
  type BytePairEncodingResult,
  type BytePairEncodingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BytePairEncodingInput { mode: string; label: string }
export interface BytePairEncodingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BytePairEncodingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BytePairEncodingInput,
): BytePairEncodingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bytePairEncoding({ name: "main", op: "configure", text: "aaabdaaabac", merges: 3 })));
    lines.push(describe(bytePairEncoding({ name: "main", op: "encode", word: "aaabac" })));
    lines.push(describe(bytePairEncoding({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bytePairEncoding({ name: "main", op: "configure", text: "aaabdaaabac", merges: 3 })));
    lines.push(attempt("bad-op", () => bytePairEncoding({ name: "main", op: "peek" } as unknown as BytePairEncodingSpec)));
    lines.push(attempt("reconfigure", () => bytePairEncoding({ name: "main", op: "configure", text: "ab", merges: 1 })));
    lines.push(attempt("encode-before-configure", () => bytePairEncoding({ name: "fresh", op: "encode", word: "aa" })));
    lines.push(attempt("empty-text", () => bytePairEncoding({ name: "other", op: "configure", text: "", merges: 1 })));
    lines.push(attempt("zero-merges", () => bytePairEncoding({ name: "other", op: "configure", text: "aaab", merges: 0 })));
    lines.push(attempt("merges-too-many", () => bytePairEncoding({ name: "other", op: "configure", text: "aaabdaaabac", merges: 16 })));
    lines.push(attempt("unknown-char", () => bytePairEncoding({ name: "main", op: "encode", word: "xyz" })));
    lines.push(attempt("bad-word", () => bytePairEncoding({ name: "main", op: "encode", word: "" })));
    lines.push(attempt("text-on-encode", () => bytePairEncoding({ name: "main", op: "encode", word: "aa", text: "aa" })));
    lines.push(attempt("secret-name", () => bytePairEncoding({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bytePairEncoding({ name: "main", op: "status", password: "x" } as unknown as BytePairEncodingSpec)));
    lines.push(attempt("unknown-field", () => bytePairEncoding({ name: "main", op: "status", retries: 3 } as unknown as BytePairEncodingSpec)));
    lines.push(`clean ${describe(bytePairEncoding({ name: "main", op: "encode", word: "aaabac" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bytePairEncoding({ name: "main", op: "configure", text: "aaabdaaabac", merges: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BytePairEncodingSpec, BytePairEncodingResult>("bytePairEncoding", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BytePairEncodingSpec, BytePairEncodingResult>("bytePairEncoding", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-empty-text", () =>
      trap<BytePairEncodingSpec, BytePairEncodingResult>("bytePairEncoding", { name: "other", op: "configure", text: "", merges: 1 })));
    lines.push(`clean ${describe(bytePairEncoding({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bytePairEncoding({ name: "main", op: "configure", text: "aaabdaaabac", merges: 3 })));
    const g = gate({ question: "finish byte-pair-encoding?" });
    const status = bytePairEncoding({ name: "main", op: "encode", word: "aaabac" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
