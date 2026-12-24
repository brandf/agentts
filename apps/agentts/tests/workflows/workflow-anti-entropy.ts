// Anti-entropy trap test workflow (PM
// 2026-12-23k slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  antiEntropy,
  type AntiEntropyResult,
  type AntiEntropySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AntiEntropyInput { mode: string; label: string }
export interface AntiEntropyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AntiEntropyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:version=${r.version ?? "-"}:entries=${r.entries}:digest=${r.digest}:peerDigest=${r.peerDigest ?? "-"}:pull=${r.pull.join("+") || "-"}:push=${r.push.join("+") || "-"}:divergent=${r.divergent ?? "-"}:repaired=${r.repaired}`;
}

export default function run(
  input: AntiEntropyInput,
): AntiEntropyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(antiEntropy({ name: "node", op: "record", key: "alpha", version: 1 })));
    lines.push(describe(antiEntropy({ name: "node", op: "record", key: "beta", version: 2 })));
    lines.push(describe(antiEntropy({ name: "node", op: "record", key: "gamma", version: 1 })));
    lines.push(describe(antiEntropy({ name: "node", op: "compare", peer: { alpha: 1, beta: 3, delta: 1 } })));
    lines.push(describe(antiEntropy({ name: "node", op: "repair", peer: { alpha: 1, beta: 3, delta: 1 } })));
    lines.push(describe(antiEntropy({ name: "node", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(antiEntropy({ name: "node", op: "record", key: "beta", version: 2 })));
    lines.push(attempt("bad-op", () => antiEntropy(
      { name: "node", op: "peek" } as unknown as AntiEntropySpec)));
    lines.push(attempt("version-zero", () => antiEntropy({ name: "node", op: "record", key: "alpha", version: 0 })));
    lines.push(attempt("regression", () => antiEntropy({ name: "node", op: "record", key: "beta", version: 1 })));
    lines.push(attempt("peer-on-record", () => antiEntropy({ name: "node", op: "record", key: "alpha", version: 1, peer: { alpha: 1 } })));
    lines.push(attempt("key-on-compare", () => antiEntropy({ name: "node", op: "compare", key: "alpha", peer: { alpha: 1 } })));
    lines.push(attempt("secret-peer-key", () => antiEntropy({ name: "node", op: "compare", peer: { apiKey: 1 } })));
    lines.push(attempt("secret-name", () => antiEntropy({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => antiEntropy(
      { name: "node", op: "status", password: "x" } as unknown as AntiEntropySpec)));
    lines.push(attempt("unknown-field", () => antiEntropy(
      { name: "node", op: "status", retries: 3 } as unknown as AntiEntropySpec)));
    lines.push(`clean ${describe(antiEntropy({ name: "node", op: "record", key: "alpha", version: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(antiEntropy({ name: "node", op: "record", key: "alpha", version: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<AntiEntropySpec, AntiEntropyResult>("antiEntropy", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AntiEntropySpec, AntiEntropyResult>("antiEntropy", { name: "node", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-version-garbage", () =>
      trap<AntiEntropySpec, AntiEntropyResult>("antiEntropy", { name: "node", op: "record", key: "beta", version: "two" })));
    lines.push(`clean ${describe(antiEntropy({ name: "node", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(antiEntropy({ name: "node", op: "record", key: "alpha", version: 1 })));
    const g = gate({ question: "finish anti-entropy?" });
    lines.push(describe(antiEntropy({ name: "node", op: "record", key: "beta", version: 2 })));
    const compared = antiEntropy({ name: "node", op: "compare", peer: { alpha: 1, beta: 2 } });
    lines.push(describe(compared));
    return { value: `kill:${g.answer}:${describe(compared)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
