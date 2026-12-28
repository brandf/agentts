// shelfreadability-ratio trap test workflow (sequence 2026-12-25cy slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  shelfreadabilityRatio,
  type ShelfreadabilityRatioResult,
  type ShelfreadabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ShelfreadabilityRatioInput { mode: string; label: string }
export interface ShelfreadabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ShelfreadabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ShelfreadabilityRatioInput,
): ShelfreadabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(shelfreadabilityRatio({ name: "main", op: "configure", shelfreadabilityfigures: [840, 1000, 510] })));
    lines.push(describe(shelfreadabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(shelfreadabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(shelfreadabilityRatio({ name: "main", op: "configure", shelfreadabilityfigures: [840, 1000, 510] })));
    lines.push(attempt("bad-op", () => shelfreadabilityRatio({ name: "main", op: "peek" } as unknown as ShelfreadabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => shelfreadabilityRatio({ name: "main", op: "configure", shelfreadabilityfigures: [840, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => shelfreadabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-shelfreadabilityfigures", () => shelfreadabilityRatio({ name: "other", op: "configure", shelfreadabilityfigures: [] } as unknown as ShelfreadabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => shelfreadabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ShelfreadabilityRatioSpec)));
    lines.push(attempt("shelfreadabilityfigures-on-query", () => shelfreadabilityRatio({ name: "main", op: "query", shelfreadabilityfigures: [840, 1000, 510], probe: 1 } as unknown as ShelfreadabilityRatioSpec)));
    lines.push(attempt("secret-name", () => shelfreadabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => shelfreadabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ShelfreadabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => shelfreadabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ShelfreadabilityRatioSpec)));
    lines.push(`clean ${describe(shelfreadabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(shelfreadabilityRatio({ name: "main", op: "configure", shelfreadabilityfigures: [840, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ShelfreadabilityRatioSpec, ShelfreadabilityRatioResult>("shelfreadabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ShelfreadabilityRatioSpec, ShelfreadabilityRatioResult>("shelfreadabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-shelfreadabilityfigures", () =>
      trap<ShelfreadabilityRatioSpec, ShelfreadabilityRatioResult>("shelfreadabilityRatio", { name: "other", op: "configure", shelfreadabilityfigures: [] })));
    lines.push(`clean ${describe(shelfreadabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(shelfreadabilityRatio({ name: "main", op: "configure", shelfreadabilityfigures: [840, 1000, 510] })));
    const g = gate({ question: "finish shelfreadability-ratio?" });
    const status = shelfreadabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
