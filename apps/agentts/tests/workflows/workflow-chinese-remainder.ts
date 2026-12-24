// chinese-remainder trap test workflow (PM
// 2026-12-23y slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  chineseRemainder,
  type ChineseRemainderResult,
  type ChineseRemainderSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ChineseRemainderInput { mode: string; label: string }
export interface ChineseRemainderOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ChineseRemainderResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ChineseRemainderInput,
): ChineseRemainderOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(chineseRemainder({ name: "main", op: "configure", residues: [2, 3, 2], moduli: [3, 5, 7] })));
    lines.push(describe(chineseRemainder({ name: "main", op: "solve" })));
    lines.push(describe(chineseRemainder({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(chineseRemainder({ name: "main", op: "configure", residues: [2, 3, 2], moduli: [3, 5, 7] })));
    lines.push(attempt("bad-op", () => chineseRemainder({ name: "main", op: "peek" } as unknown as ChineseRemainderSpec)));
    lines.push(attempt("reconfigure", () => chineseRemainder({ name: "main", op: "configure", residues: [1], moduli: [2] })));
    lines.push(attempt("solve-before-configure", () => chineseRemainder({ name: "fresh", op: "solve" })));
    lines.push(attempt("bad-modulus", () => chineseRemainder({ name: "other", op: "configure", residues: [0], moduli: [1] })));
    lines.push(describe(chineseRemainder({ name: "nc", op: "configure", residues: [1, 2], moduli: [4, 6] })));
    lines.push(attempt("non-coprime", () => chineseRemainder({ name: "nc", op: "solve" })));
    lines.push(attempt("residues-on-solve", () => chineseRemainder({ name: "main", op: "solve", residues: [1] })));
    lines.push(attempt("secret-name", () => chineseRemainder({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => chineseRemainder({ name: "main", op: "status", password: "x" } as unknown as ChineseRemainderSpec)));
    lines.push(attempt("unknown-field", () => chineseRemainder({ name: "main", op: "status", retries: 3 } as unknown as ChineseRemainderSpec)));
    lines.push(`clean ${describe(chineseRemainder({ name: "main", op: "solve" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(chineseRemainder({ name: "main", op: "configure", residues: [2, 3, 2], moduli: [3, 5, 7] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ChineseRemainderSpec, ChineseRemainderResult>("chineseRemainder", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ChineseRemainderSpec, ChineseRemainderResult>("chineseRemainder", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-modulus", () =>
      trap<ChineseRemainderSpec, ChineseRemainderResult>("chineseRemainder", { name: "other", op: "configure", residues: [0], moduli: [1] })));
    lines.push(`clean ${describe(chineseRemainder({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(chineseRemainder({ name: "main", op: "configure", residues: [2, 3, 2], moduli: [3, 5, 7] })));
    const g = gate({ question: "finish chinese-remainder?" });
    const status = chineseRemainder({ name: "main", op: "solve" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
