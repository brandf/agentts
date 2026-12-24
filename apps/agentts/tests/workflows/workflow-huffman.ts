// huffman trap test workflow (PM
// 2026-12-23p slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  huffman,
  type HuffmanResult,
  type HuffmanSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HuffmanInput { mode: string; label: string }
export interface HuffmanOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HuffmanResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:symbols=${r.symbols.join(";") || "-"}:codes=${r.codes.join(";") || "-"}`;
}

export default function run(
  input: HuffmanInput,
): HuffmanOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(huffman({ name: "vocab", op: "add-symbol", symbol: "a", freq: 5 })));
    lines.push(describe(huffman({ name: "vocab", op: "add-symbol", symbol: "b", freq: 2 })));
    lines.push(describe(huffman({ name: "vocab", op: "add-symbol", symbol: "c", freq: 1 })));
    lines.push(describe(huffman({ name: "vocab", op: "add-symbol", symbol: "d", freq: 1 })));
    lines.push(describe(huffman({ name: "vocab", op: "add-symbol", symbol: "e", freq: 3 })));
    lines.push(describe(huffman({ name: "vocab", op: "build" })));
    lines.push(describe(huffman({ name: "vocab", op: "status", symbol: "c" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(huffman({ name: "vocab", op: "add-symbol", symbol: "a", freq: 5 })));
    lines.push(attempt("bad-op", () => huffman({ name: "vocab", op: "peek" } as unknown as HuffmanSpec)));
    lines.push(attempt("duplicate-symbol", () => huffman({ name: "vocab", op: "add-symbol", symbol: "a", freq: 3 })));
    lines.push(attempt("zero-freq", () => huffman({ name: "vocab", op: "add-symbol", symbol: "b", freq: 0 })));
    lines.push(attempt("build-single", () => huffman({ name: "vocab", op: "build" })));
    lines.push(attempt("unknown-symbol", () => huffman({ name: "vocab", op: "status", symbol: "ghost" })));
    lines.push(attempt("freq-on-build", () => huffman({ name: "vocab", op: "build", freq: 3 })));
    lines.push(attempt("secret-name", () => huffman({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => huffman({ name: "vocab", op: "status", password: "x" } as unknown as HuffmanSpec)));
    lines.push(attempt("unknown-field", () => huffman({ name: "vocab", op: "status", retries: 3 } as unknown as HuffmanSpec)));
    lines.push(describe(huffman({ name: "vocab", op: "add-symbol", symbol: "b", freq: 2 })));
    lines.push(`clean ${describe(huffman({ name: "vocab", op: "build" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(huffman({ name: "vocab", op: "add-symbol", symbol: "a", freq: 5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<HuffmanSpec, HuffmanResult>("huffman", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HuffmanSpec, HuffmanResult>("huffman", { name: "vocab", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-freq-garbage", () =>
      trap<HuffmanSpec, HuffmanResult>("huffman", { name: "vocab", op: "add-symbol", symbol: "b", freq: "x" })));
    lines.push(`clean ${describe(huffman({ name: "vocab", op: "status", symbol: "a" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(huffman({ name: "vocab", op: "add-symbol", symbol: "a", freq: 5 })));
    const g = gate({ question: "finish huffman?" });
    lines.push(describe(huffman({ name: "vocab", op: "add-symbol", symbol: "b", freq: 2 })));
    const status = huffman({ name: "vocab", op: "build" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
