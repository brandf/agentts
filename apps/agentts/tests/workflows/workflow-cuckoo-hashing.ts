// cuckoo-hashing trap test workflow (PM
// 2026-12-23z slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cuckooHashing,
  type CuckooHashingResult,
  type CuckooHashingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CuckooHashingInput { mode: string; label: string }
export interface CuckooHashingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CuckooHashingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CuckooHashingInput,
): CuckooHashingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cuckooHashing({ name: "main", op: "configure", keys: [10, 22, 32, 15, 7], size: 5 })));
    lines.push(describe(cuckooHashing({ name: "main", op: "search", key: 32 })));
    lines.push(describe(cuckooHashing({ name: "main", op: "search", key: 99 })));
    lines.push(describe(cuckooHashing({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cuckooHashing({ name: "main", op: "configure", keys: [10, 22, 32, 15, 7], size: 5 })));
    lines.push(attempt("bad-op", () => cuckooHashing({ name: "main", op: "peek" } as unknown as CuckooHashingSpec)));
    lines.push(attempt("reconfigure", () => cuckooHashing({ name: "main", op: "configure", keys: [1], size: 5 })));
    lines.push(attempt("search-before-configure", () => cuckooHashing({ name: "fresh", op: "search", key: 1 })));
    lines.push(attempt("duplicate-key", () => cuckooHashing({ name: "other", op: "configure", keys: [5, 5], size: 5 })));
    lines.push(attempt("cuckoo-cycle", () => cuckooHashing({ name: "other", op: "configure", keys: [0, 25, 50], size: 5 })));
    lines.push(attempt("cuckoo-overflow", () => cuckooHashing({ name: "other", op: "configure", keys: [1, 2, 3, 4, 5], size: 2 })));
    lines.push(attempt("keys-on-search", () => cuckooHashing({ name: "main", op: "search", key: 32, keys: [1] })));
    lines.push(attempt("secret-name", () => cuckooHashing({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cuckooHashing({ name: "main", op: "status", password: "x" } as unknown as CuckooHashingSpec)));
    lines.push(attempt("unknown-field", () => cuckooHashing({ name: "main", op: "status", retries: 3 } as unknown as CuckooHashingSpec)));
    lines.push(`clean ${describe(cuckooHashing({ name: "main", op: "search", key: 32 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cuckooHashing({ name: "main", op: "configure", keys: [10, 22, 32, 15, 7], size: 5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CuckooHashingSpec, CuckooHashingResult>("cuckooHashing", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CuckooHashingSpec, CuckooHashingResult>("cuckooHashing", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate-key", () =>
      trap<CuckooHashingSpec, CuckooHashingResult>("cuckooHashing", { name: "other", op: "configure", keys: [5, 5], size: 5 })));
    lines.push(`clean ${describe(cuckooHashing({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cuckooHashing({ name: "main", op: "configure", keys: [10, 22, 32, 15, 7], size: 5 })));
    const g = gate({ question: "finish cuckoo-hashing?" });
    const status = cuckooHashing({ name: "main", op: "search", key: 32 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
