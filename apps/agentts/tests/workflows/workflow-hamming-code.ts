// hamming-code trap test workflow (PM
// 2026-12-24a slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hammingCode,
  type HammingCodeResult,
  type HammingCodeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HammingCodeInput { mode: string; label: string }
export interface HammingCodeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HammingCodeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HammingCodeInput,
): HammingCodeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hammingCode({ name: "main", op: "configure", data: "1011" })));
    lines.push(describe(hammingCode({ name: "main", op: "decode", received: "0110111" })));
    lines.push(describe(hammingCode({ name: "main", op: "decode", received: "0110011" })));
    lines.push(describe(hammingCode({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hammingCode({ name: "main", op: "configure", data: "1011" })));
    lines.push(attempt("bad-op", () => hammingCode({ name: "main", op: "peek" } as unknown as HammingCodeSpec)));
    lines.push(attempt("reconfigure", () => hammingCode({ name: "main", op: "configure", data: "0000" })));
    lines.push(attempt("decode-before-configure", () => hammingCode({ name: "fresh", op: "decode", received: "0110011" })));
    lines.push(attempt("double-error", () => hammingCode({ name: "main", op: "decode", received: "1010011" })));
    lines.push(attempt("bad-codeword", () => hammingCode({ name: "main", op: "decode", received: "011001" })));
    lines.push(attempt("bad-data", () => hammingCode({ name: "other", op: "configure", data: "1021" })));
    lines.push(attempt("data-on-decode", () => hammingCode({ name: "main", op: "decode", received: "0110011", data: "1011" })));
    lines.push(attempt("secret-name", () => hammingCode({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hammingCode({ name: "main", op: "status", password: "x" } as unknown as HammingCodeSpec)));
    lines.push(attempt("unknown-field", () => hammingCode({ name: "main", op: "status", retries: 3 } as unknown as HammingCodeSpec)));
    lines.push(`clean ${describe(hammingCode({ name: "main", op: "decode", received: "0110111" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hammingCode({ name: "main", op: "configure", data: "1011" })));
    lines.push(attempt("direct-garbage", () =>
      trap<HammingCodeSpec, HammingCodeResult>("hammingCode", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HammingCodeSpec, HammingCodeResult>("hammingCode", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-double-error", () =>
      trap<HammingCodeSpec, HammingCodeResult>("hammingCode", { name: "main", op: "decode", received: "1010011" })));
    lines.push(`clean ${describe(hammingCode({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hammingCode({ name: "main", op: "configure", data: "1011" })));
    const g = gate({ question: "finish hamming-code?" });
    const status = hammingCode({ name: "main", op: "decode", received: "0110111" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
