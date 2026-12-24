// arithmetic-coding trap test workflow (PM
// 2026-12-24b slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  arithmeticCoding,
  type ArithmeticCodingResult,
  type ArithmeticCodingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ArithmeticCodingInput { mode: string; label: string }
export interface ArithmeticCodingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ArithmeticCodingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ArithmeticCodingInput,
): ArithmeticCodingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(arithmeticCoding({ name: "main", op: "configure", text: "banana", probs: ["a=3", "b=1", "n=2"] })));
    lines.push(describe(arithmeticCoding({ name: "main", op: "decode", code: "163/288", chars: 6 })));
    lines.push(describe(arithmeticCoding({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(arithmeticCoding({ name: "main", op: "configure", text: "banana", probs: ["a=3", "b=1", "n=2"] })));
    lines.push(attempt("bad-op", () => arithmeticCoding({ name: "main", op: "peek" } as unknown as ArithmeticCodingSpec)));
    lines.push(attempt("reconfigure", () => arithmeticCoding({ name: "main", op: "configure", text: "a", probs: ["a=1"] })));
    lines.push(attempt("decode-before-configure", () => arithmeticCoding({ name: "fresh", op: "decode", code: "1/2", chars: 1 })));
    lines.push(attempt("empty-text", () => arithmeticCoding({ name: "other", op: "configure", text: "", probs: ["a=1"] })));
    lines.push(attempt("zero-probability", () => arithmeticCoding({ name: "other", op: "configure", text: "a", probs: ["a=0"] })));
    lines.push(attempt("duplicate-symbol", () => arithmeticCoding({ name: "other", op: "configure", text: "a", probs: ["a=1", "a=2"] })));
    lines.push(attempt("missing-symbol", () => arithmeticCoding({ name: "other", op: "configure", text: "xyz", probs: ["a=1"] })));
    lines.push(attempt("bad-code", () => arithmeticCoding({ name: "main", op: "decode", code: "3/2", chars: 6 })));
    lines.push(attempt("bad-chars", () => arithmeticCoding({ name: "main", op: "decode", code: "1/2", chars: 0 })));
    lines.push(attempt("text-on-decode", () => arithmeticCoding({ name: "main", op: "decode", code: "1/2", chars: 1, text: "a" })));
    lines.push(attempt("secret-name", () => arithmeticCoding({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => arithmeticCoding({ name: "main", op: "status", password: "x" } as unknown as ArithmeticCodingSpec)));
    lines.push(attempt("unknown-field", () => arithmeticCoding({ name: "main", op: "status", retries: 3 } as unknown as ArithmeticCodingSpec)));
    lines.push(`clean ${describe(arithmeticCoding({ name: "main", op: "decode", code: "163/288", chars: 6 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(arithmeticCoding({ name: "main", op: "configure", text: "banana", probs: ["a=3", "b=1", "n=2"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ArithmeticCodingSpec, ArithmeticCodingResult>("arithmeticCoding", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ArithmeticCodingSpec, ArithmeticCodingResult>("arithmeticCoding", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-zero-probability", () =>
      trap<ArithmeticCodingSpec, ArithmeticCodingResult>("arithmeticCoding", { name: "other", op: "configure", text: "a", probs: ["a=0"] })));
    lines.push(`clean ${describe(arithmeticCoding({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(arithmeticCoding({ name: "main", op: "configure", text: "banana", probs: ["a=3", "b=1", "n=2"] })));
    const g = gate({ question: "finish arithmetic-coding?" });
    const status = arithmeticCoding({ name: "main", op: "decode", code: "163/288", chars: 6 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
