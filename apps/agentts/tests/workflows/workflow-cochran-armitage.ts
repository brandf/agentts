// cochran-armitage trap test workflow (PM 2026-12-25f slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cochranArmitage,
  type CochranArmitageResult,
  type CochranArmitageSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CochranArmitageInput { mode: string; label: string }
export interface CochranArmitageOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CochranArmitageResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CochranArmitageInput,
): CochranArmitageOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cochranArmitage({ name: "main", op: "configure", scores: [0, 1, 2], events: [5, 12, 20], totals: [50, 50, 50] })));
    lines.push(describe(cochranArmitage({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cochranArmitage({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cochranArmitage({ name: "main", op: "configure", scores: [0, 1, 2], events: [5, 12, 20], totals: [50, 50, 50] })));
    lines.push(attempt("bad-op", () => cochranArmitage({ name: "main", op: "peek" } as unknown as CochranArmitageSpec)));
    lines.push(attempt("reconfigure", () => cochranArmitage({ name: "main", op: "configure", scores: [0, 1, 2], events: [5, 12, 20], totals: [50, 50, 50] })));
    lines.push(attempt("query-before-configure", () => cochranArmitage({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-scores", () => cochranArmitage({ name: "other", op: "configure", scores: [0], events: [5, 12, 20], totals: [50, 50, 50] } as unknown as CochranArmitageSpec)));
    lines.push(attempt("bad-events", () => cochranArmitage({ name: "other", op: "configure", scores: [0, 1, 2], events: [5], totals: [50, 50, 50] } as unknown as CochranArmitageSpec)));
    lines.push(attempt("bad-totals", () => cochranArmitage({ name: "other", op: "configure", scores: [0, 1, 2], events: [5, 12, 20], totals: [50] } as unknown as CochranArmitageSpec)));
    lines.push(attempt("bad-probe", () => cochranArmitage({ name: "main", op: "query", probe: 0 } as unknown as CochranArmitageSpec)));
    lines.push(attempt("scores-on-query", () => cochranArmitage({ name: "main", op: "query", scores: [0, 1, 2], probe: 1 } as unknown as CochranArmitageSpec)));
    lines.push(attempt("secret-name", () => cochranArmitage({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cochranArmitage({ name: "main", op: "status", password: "x" } as unknown as CochranArmitageSpec)));
    lines.push(attempt("unknown-field", () => cochranArmitage({ name: "main", op: "status", retries: 3 } as unknown as CochranArmitageSpec)));
    lines.push(`clean ${describe(cochranArmitage({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cochranArmitage({ name: "main", op: "configure", scores: [0, 1, 2], events: [5, 12, 20], totals: [50, 50, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CochranArmitageSpec, CochranArmitageResult>("cochranArmitage", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CochranArmitageSpec, CochranArmitageResult>("cochranArmitage", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-totals", () =>
      trap<CochranArmitageSpec, CochranArmitageResult>("cochranArmitage", { name: "other", op: "configure", scores: [0, 1, 2], events: [5, 12, 20], totals: [50] })));
    lines.push(`clean ${describe(cochranArmitage({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cochranArmitage({ name: "main", op: "configure", scores: [0, 1, 2], events: [5, 12, 20], totals: [50, 50, 50] })));
    const g = gate({ question: "finish cochran-armitage?" });
    const status = cochranArmitage({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
