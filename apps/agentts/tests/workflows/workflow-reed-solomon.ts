// reed-solomon trap test workflow (PM
// 2026-12-24b slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reedSolomon,
  type ReedSolomonResult,
  type ReedSolomonSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReedSolomonInput { mode: string; label: string }
export interface ReedSolomonOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReedSolomonResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReedSolomonInput,
): ReedSolomonOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reedSolomon({ name: "main", op: "configure", data: [72, 101, 108, 108, 111], parity: 2 })));
    lines.push(describe(reedSolomon({ name: "main", op: "recover", shards: ["0:72", "2:108", "4:111", "5:66", "6:214"] })));
    lines.push(describe(reedSolomon({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reedSolomon({ name: "main", op: "configure", data: [72, 101, 108, 108, 111], parity: 2 })));
    lines.push(attempt("bad-op", () => reedSolomon({ name: "main", op: "peek" } as unknown as ReedSolomonSpec)));
    lines.push(attempt("reconfigure", () => reedSolomon({ name: "main", op: "configure", data: [1], parity: 1 })));
    lines.push(attempt("recover-before-configure", () => reedSolomon({ name: "fresh", op: "recover", shards: ["0:72"] })));
    lines.push(attempt("too-few", () => reedSolomon({ name: "main", op: "recover", shards: ["0:72", "1:101"] })));
    lines.push(attempt("corrupt-shard", () => reedSolomon({ name: "main", op: "recover", shards: ["0:73", "1:101", "2:108", "3:108", "4:111"] })));
    lines.push(attempt("duplicate-shard", () => reedSolomon({ name: "main", op: "recover", shards: ["0:72", "0:72", "1:101", "2:108", "3:108"] })));
    lines.push(attempt("bad-index", () => reedSolomon({ name: "main", op: "recover", shards: ["9:1", "0:72", "1:101", "2:108", "3:108"] })));
    lines.push(attempt("empty-data", () => reedSolomon({ name: "other", op: "configure", data: [], parity: 1 })));
    lines.push(attempt("bad-parity", () => reedSolomon({ name: "other", op: "configure", data: [1], parity: 0 })));
    lines.push(attempt("bad-byte", () => reedSolomon({ name: "other", op: "configure", data: [256], parity: 1 })));
    lines.push(attempt("data-on-recover", () => reedSolomon({ name: "main", op: "recover", shards: ["0:72"], data: [1] })));
    lines.push(attempt("secret-name", () => reedSolomon({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reedSolomon({ name: "main", op: "status", password: "x" } as unknown as ReedSolomonSpec)));
    lines.push(attempt("unknown-field", () => reedSolomon({ name: "main", op: "status", retries: 3 } as unknown as ReedSolomonSpec)));
    lines.push(`clean ${describe(reedSolomon({ name: "main", op: "recover", shards: ["0:72", "2:108", "4:111", "5:66", "6:214"] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reedSolomon({ name: "main", op: "configure", data: [72, 101, 108, 108, 111], parity: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReedSolomonSpec, ReedSolomonResult>("reedSolomon", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReedSolomonSpec, ReedSolomonResult>("reedSolomon", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate-shard", () =>
      trap<ReedSolomonSpec, ReedSolomonResult>("reedSolomon", { name: "main", op: "recover", shards: ["0:72", "0:72"] })));
    lines.push(`clean ${describe(reedSolomon({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reedSolomon({ name: "main", op: "configure", data: [72, 101, 108, 108, 111], parity: 2 })));
    const g = gate({ question: "finish reed-solomon?" });
    const status = reedSolomon({ name: "main", op: "recover", shards: ["0:72", "2:108", "4:111", "5:66", "6:214"] });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
