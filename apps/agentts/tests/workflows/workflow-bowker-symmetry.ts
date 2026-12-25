// bowker-symmetry trap test workflow (PM 2026-12-25e slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bowkerSymmetry,
  type BowkerSymmetryResult,
  type BowkerSymmetrySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BowkerSymmetryInput { mode: string; label: string }
export interface BowkerSymmetryOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BowkerSymmetryResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BowkerSymmetryInput,
): BowkerSymmetryOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bowkerSymmetry({ name: "main", op: "configure", table: [[10, 5, 2], [3, 12, 4], [1, 6, 9]] })));
    lines.push(describe(bowkerSymmetry({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bowkerSymmetry({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bowkerSymmetry({ name: "main", op: "configure", table: [[10, 5, 2], [3, 12, 4], [1, 6, 9]] })));
    lines.push(attempt("bad-op", () => bowkerSymmetry({ name: "main", op: "peek" } as unknown as BowkerSymmetrySpec)));
    lines.push(attempt("reconfigure", () => bowkerSymmetry({ name: "main", op: "configure", table: [[10, 5, 2], [3, 12, 4], [1, 6, 9]] })));
    lines.push(attempt("query-before-configure", () => bowkerSymmetry({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-table", () => bowkerSymmetry({ name: "other", op: "configure", table: [[10, 5], [3]] } as unknown as BowkerSymmetrySpec)));
    lines.push(attempt("bad-probe", () => bowkerSymmetry({ name: "main", op: "query", probe: 0 } as unknown as BowkerSymmetrySpec)));
    lines.push(attempt("table-on-query", () => bowkerSymmetry({ name: "main", op: "query", table: [[10, 5, 2], [3, 12, 4], [1, 6, 9]], probe: 1 } as unknown as BowkerSymmetrySpec)));
    lines.push(attempt("secret-name", () => bowkerSymmetry({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bowkerSymmetry({ name: "main", op: "status", password: "x" } as unknown as BowkerSymmetrySpec)));
    lines.push(attempt("unknown-field", () => bowkerSymmetry({ name: "main", op: "status", retries: 3 } as unknown as BowkerSymmetrySpec)));
    lines.push(`clean ${describe(bowkerSymmetry({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bowkerSymmetry({ name: "main", op: "configure", table: [[10, 5, 2], [3, 12, 4], [1, 6, 9]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BowkerSymmetrySpec, BowkerSymmetryResult>("bowkerSymmetry", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BowkerSymmetrySpec, BowkerSymmetryResult>("bowkerSymmetry", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-table", () =>
      trap<BowkerSymmetrySpec, BowkerSymmetryResult>("bowkerSymmetry", { name: "other", op: "configure", table: [[10, 5], [3]] })));
    lines.push(`clean ${describe(bowkerSymmetry({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bowkerSymmetry({ name: "main", op: "configure", table: [[10, 5, 2], [3, 12, 4], [1, 6, 9]] })));
    const g = gate({ question: "finish bowker-symmetry?" });
    const status = bowkerSymmetry({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
