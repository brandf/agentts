// brillouin-index trap test workflow (PM 2026-12-25p slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  brillouinIndex,
  type BrillouinIndexResult,
  type BrillouinIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BrillouinIndexInput { mode: string; label: string }
export interface BrillouinIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BrillouinIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BrillouinIndexInput,
): BrillouinIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(brillouinIndex({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(describe(brillouinIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(brillouinIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(brillouinIndex({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(attempt("bad-op", () => brillouinIndex({ name: "main", op: "peek" } as unknown as BrillouinIndexSpec)));
    lines.push(attempt("reconfigure", () => brillouinIndex({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(attempt("query-before-configure", () => brillouinIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => brillouinIndex({ name: "other", op: "configure", counts: [] } as unknown as BrillouinIndexSpec)));
    lines.push(attempt("bad-probe", () => brillouinIndex({ name: "main", op: "query", probe: 0 } as unknown as BrillouinIndexSpec)));
    lines.push(attempt("counts-on-query", () => brillouinIndex({ name: "main", op: "query", counts: [10, 20, 30, 40], probe: 1 } as unknown as BrillouinIndexSpec)));
    lines.push(attempt("secret-name", () => brillouinIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => brillouinIndex({ name: "main", op: "status", password: "x" } as unknown as BrillouinIndexSpec)));
    lines.push(attempt("unknown-field", () => brillouinIndex({ name: "main", op: "status", retries: 3 } as unknown as BrillouinIndexSpec)));
    lines.push(`clean ${describe(brillouinIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(brillouinIndex({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BrillouinIndexSpec, BrillouinIndexResult>("brillouinIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BrillouinIndexSpec, BrillouinIndexResult>("brillouinIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-counts", () =>
      trap<BrillouinIndexSpec, BrillouinIndexResult>("brillouinIndex", { name: "other", op: "configure", counts: [] })));
    lines.push(`clean ${describe(brillouinIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(brillouinIndex({ name: "main", op: "configure", counts: [10, 20, 30, 40] })));
    const g = gate({ question: "finish brillouin-index?" });
    const status = brillouinIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
