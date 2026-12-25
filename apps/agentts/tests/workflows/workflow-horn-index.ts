// horn-index trap test workflow (PM 2026-12-25q slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hornIndex,
  type HornIndexResult,
  type HornIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HornIndexInput { mode: string; label: string }
export interface HornIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HornIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HornIndexInput,
): HornIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hornIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [40, 30, 20, 10] })));
    lines.push(describe(hornIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hornIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hornIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [40, 30, 20, 10] })));
    lines.push(attempt("bad-op", () => hornIndex({ name: "main", op: "peek" } as unknown as HornIndexSpec)));
    lines.push(attempt("reconfigure", () => hornIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [40, 30, 20, 10] })));
    lines.push(attempt("query-before-configure", () => hornIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => hornIndex({ name: "other", op: "configure", groupA: [], groupB: [40, 30, 20, 10] } as unknown as HornIndexSpec)));
    lines.push(attempt("bad-groupB", () => hornIndex({ name: "other", op: "configure", groupA: [10, 20, 30, 40], groupB: [] } as unknown as HornIndexSpec)));
    lines.push(attempt("bad-probe", () => hornIndex({ name: "main", op: "query", probe: 0 } as unknown as HornIndexSpec)));
    lines.push(attempt("groupA-on-query", () => hornIndex({ name: "main", op: "query", groupA: [10, 20, 30, 40], probe: 1 } as unknown as HornIndexSpec)));
    lines.push(attempt("secret-name", () => hornIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hornIndex({ name: "main", op: "status", password: "x" } as unknown as HornIndexSpec)));
    lines.push(attempt("unknown-field", () => hornIndex({ name: "main", op: "status", retries: 3 } as unknown as HornIndexSpec)));
    lines.push(`clean ${describe(hornIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hornIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [40, 30, 20, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HornIndexSpec, HornIndexResult>("hornIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HornIndexSpec, HornIndexResult>("hornIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groupB", () =>
      trap<HornIndexSpec, HornIndexResult>("hornIndex", { name: "other", op: "configure", groupA: [10, 20, 30, 40], groupB: [] })));
    lines.push(`clean ${describe(hornIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hornIndex({ name: "main", op: "configure", groupA: [10, 20, 30, 40], groupB: [40, 30, 20, 10] })));
    const g = gate({ question: "finish horn-index?" });
    const status = hornIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
