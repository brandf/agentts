// levins-niche-breadth trap test workflow (sequence 2026-12-25u slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  levinsNicheBreadth,
  type LevinsNicheBreadthResult,
  type LevinsNicheBreadthSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LevinsNicheBreadthInput { mode: string; label: string }
export interface LevinsNicheBreadthOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LevinsNicheBreadthResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LevinsNicheBreadthInput,
): LevinsNicheBreadthOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(levinsNicheBreadth({ name: "main", op: "configure", counts: [40, 30, 20, 10] })));
    lines.push(describe(levinsNicheBreadth({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(levinsNicheBreadth({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(levinsNicheBreadth({ name: "main", op: "configure", counts: [40, 30, 20, 10] })));
    lines.push(attempt("bad-op", () => levinsNicheBreadth({ name: "main", op: "peek" } as unknown as LevinsNicheBreadthSpec)));
    lines.push(attempt("reconfigure", () => levinsNicheBreadth({ name: "main", op: "configure", counts: [40, 30, 20, 10] })));
    lines.push(attempt("query-before-configure", () => levinsNicheBreadth({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => levinsNicheBreadth({ name: "other", op: "configure", counts: [] } as unknown as LevinsNicheBreadthSpec)));
    lines.push(attempt("bad-probe", () => levinsNicheBreadth({ name: "main", op: "query", probe: 0 } as unknown as LevinsNicheBreadthSpec)));
    lines.push(attempt("counts-on-query", () => levinsNicheBreadth({ name: "main", op: "query", counts: [40, 30, 20, 10], probe: 1 } as unknown as LevinsNicheBreadthSpec)));
    lines.push(attempt("secret-name", () => levinsNicheBreadth({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => levinsNicheBreadth({ name: "main", op: "status", password: "x" } as unknown as LevinsNicheBreadthSpec)));
    lines.push(attempt("unknown-field", () => levinsNicheBreadth({ name: "main", op: "status", retries: 3 } as unknown as LevinsNicheBreadthSpec)));
    lines.push(`clean ${describe(levinsNicheBreadth({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(levinsNicheBreadth({ name: "main", op: "configure", counts: [40, 30, 20, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LevinsNicheBreadthSpec, LevinsNicheBreadthResult>("levinsNicheBreadth", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LevinsNicheBreadthSpec, LevinsNicheBreadthResult>("levinsNicheBreadth", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-counts", () =>
      trap<LevinsNicheBreadthSpec, LevinsNicheBreadthResult>("levinsNicheBreadth", { name: "other", op: "configure", counts: [] })));
    lines.push(`clean ${describe(levinsNicheBreadth({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(levinsNicheBreadth({ name: "main", op: "configure", counts: [40, 30, 20, 10] })));
    const g = gate({ question: "finish levins-niche-breadth?" });
    const status = levinsNicheBreadth({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
