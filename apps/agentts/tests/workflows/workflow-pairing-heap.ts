// pairing-heap trap test workflow (PM
// 2026-12-24b slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pairingHeap,
  type PairingHeapResult,
  type PairingHeapSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PairingHeapInput { mode: string; label: string }
export interface PairingHeapOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PairingHeapResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PairingHeapInput,
): PairingHeapOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pairingHeap({ name: "main", op: "configure", entries: ["a:5", "b:3", "c:8", "d:1", "e:3"], decreases: ["e:0"] })));
    lines.push(describe(pairingHeap({ name: "main", op: "extract", takes: 2 })));
    lines.push(describe(pairingHeap({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pairingHeap({ name: "main", op: "configure", entries: ["a:5", "b:3", "c:8", "d:1", "e:3"], decreases: ["e:0"] })));
    lines.push(attempt("bad-op", () => pairingHeap({ name: "main", op: "peek" } as unknown as PairingHeapSpec)));
    lines.push(attempt("reconfigure", () => pairingHeap({ name: "main", op: "configure", entries: ["x:1"] })));
    lines.push(attempt("extract-before-configure", () => pairingHeap({ name: "fresh", op: "extract", takes: 1 })));
    lines.push(attempt("duplicate-entry", () => pairingHeap({ name: "other", op: "configure", entries: ["a:1", "a:2"] })));
    lines.push(attempt("bad-priority", () => pairingHeap({ name: "other", op: "configure", entries: ["a:high"] })));
    lines.push(attempt("unknown-decrease", () => pairingHeap({ name: "other", op: "configure", entries: ["a:1"], decreases: ["z:0"] })));
    lines.push(attempt("decrease-not-lower", () => pairingHeap({ name: "other", op: "configure", entries: ["a:1"], decreases: ["a:1"] })));
    lines.push(attempt("extract-empty", () => pairingHeap({ name: "main", op: "extract", takes: 6 })));
    lines.push(attempt("bad-takes", () => pairingHeap({ name: "main", op: "extract", takes: 0 })));
    lines.push(attempt("entries-on-extract", () => pairingHeap({ name: "main", op: "extract", takes: 1, entries: ["a:1"] })));
    lines.push(attempt("secret-name", () => pairingHeap({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pairingHeap({ name: "main", op: "status", password: "x" } as unknown as PairingHeapSpec)));
    lines.push(attempt("unknown-field", () => pairingHeap({ name: "main", op: "status", retries: 3 } as unknown as PairingHeapSpec)));
    lines.push(`clean ${describe(pairingHeap({ name: "main", op: "extract", takes: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pairingHeap({ name: "main", op: "configure", entries: ["a:5", "b:3", "c:8", "d:1", "e:3"], decreases: ["e:0"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PairingHeapSpec, PairingHeapResult>("pairingHeap", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PairingHeapSpec, PairingHeapResult>("pairingHeap", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate-entry", () =>
      trap<PairingHeapSpec, PairingHeapResult>("pairingHeap", { name: "other", op: "configure", entries: ["a:1", "a:2"] })));
    lines.push(`clean ${describe(pairingHeap({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pairingHeap({ name: "main", op: "configure", entries: ["a:5", "b:3", "c:8", "d:1", "e:3"], decreases: ["e:0"] })));
    const g = gate({ question: "finish pairing-heap?" });
    const status = pairingHeap({ name: "main", op: "extract", takes: 2 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
