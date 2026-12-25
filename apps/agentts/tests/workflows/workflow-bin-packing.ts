// bin-packing trap test workflow (PM
// 2026-12-24l slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  binPacking,
  type BinPackingResult,
  type BinPackingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BinPackingInput { mode: string; label: string }
export interface BinPackingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BinPackingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BinPackingInput,
): BinPackingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(binPacking({ name: "main", op: "configure", items: [6, 5, 4, 3, 2], capacity: 10 })));
    lines.push(describe(binPacking({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(binPacking({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(binPacking({ name: "main", op: "configure", items: [6, 5, 4, 3, 2], capacity: 10 })));
    lines.push(attempt("bad-op", () => binPacking({ name: "main", op: "peek" } as unknown as BinPackingSpec)));
    lines.push(attempt("reconfigure", () => binPacking({ name: "main", op: "configure", items: [6, 5, 4, 3, 2], capacity: 10 })));
    lines.push(attempt("query-before-configure", () => binPacking({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-items", () => binPacking({ name: "other", op: "configure", items: [6, 11], capacity: 10 } as unknown as BinPackingSpec)));
    lines.push(attempt("bad-capacity", () => binPacking({ name: "other", op: "configure", items: [6], capacity: 0 } as unknown as BinPackingSpec)));
    lines.push(attempt("bad-probe", () => binPacking({ name: "main", op: "query", probe: 0 } as unknown as BinPackingSpec)));
    lines.push(attempt("items-on-query", () => binPacking({ name: "main", op: "query", items: [6, 5], probe: 1 } as unknown as BinPackingSpec)));
    lines.push(attempt("secret-name", () => binPacking({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => binPacking({ name: "main", op: "status", password: "x" } as unknown as BinPackingSpec)));
    lines.push(attempt("unknown-field", () => binPacking({ name: "main", op: "status", retries: 3 } as unknown as BinPackingSpec)));
    lines.push(`clean ${describe(binPacking({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(binPacking({ name: "main", op: "configure", items: [6, 5, 4, 3, 2], capacity: 10 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BinPackingSpec, BinPackingResult>("binPacking", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BinPackingSpec, BinPackingResult>("binPacking", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-capacity", () =>
      trap<BinPackingSpec, BinPackingResult>("binPacking", { name: "other", op: "configure", items: [6], capacity: -1 })));
    lines.push(`clean ${describe(binPacking({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(binPacking({ name: "main", op: "configure", items: [6, 5, 4, 3, 2], capacity: 10 })));
    const g = gate({ question: "finish bin-packing?" });
    const status = binPacking({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
