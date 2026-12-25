// levene trap test workflow (PM 2026-12-24w slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  levene,
  type LeveneResult,
  type LeveneSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LeveneInput { mode: string; label: string }
export interface LeveneOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LeveneResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LeveneInput,
): LeveneOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(levene({ name: "main", op: "configure", groups: [[1, 2, 3, 4], [2, 4, 6, 8], [5, 5, 6, 7]], alpha: 0.05 })));
    lines.push(describe(levene({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(levene({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(levene({ name: "main", op: "configure", groups: [[1, 2, 3, 4], [2, 4, 6, 8], [5, 5, 6, 7]], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => levene({ name: "main", op: "peek" } as unknown as LeveneSpec)));
    lines.push(attempt("reconfigure", () => levene({ name: "main", op: "configure", groups: [[1, 2, 3, 4], [2, 4, 6, 8], [5, 5, 6, 7]], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => levene({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groups", () => levene({ name: "other", op: "configure", groups: [[1, 2, 3, 4], [2]], alpha: 0.05 } as unknown as LeveneSpec)));
    lines.push(attempt("bad-alpha", () => levene({ name: "other", op: "configure", groups: [[1, 2, 3, 4], [2, 4, 6, 8], [5, 5, 6, 7]], alpha: 0 } as unknown as LeveneSpec)));
    lines.push(attempt("bad-probe", () => levene({ name: "main", op: "query", probe: 0 } as unknown as LeveneSpec)));
    lines.push(attempt("groups-on-query", () => levene({ name: "main", op: "query", groups: [[1, 2, 3, 4], [2, 4, 6, 8], [5, 5, 6, 7]], probe: 1 } as unknown as LeveneSpec)));
    lines.push(attempt("secret-name", () => levene({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => levene({ name: "main", op: "status", password: "x" } as unknown as LeveneSpec)));
    lines.push(attempt("unknown-field", () => levene({ name: "main", op: "status", retries: 3 } as unknown as LeveneSpec)));
    lines.push(`clean ${describe(levene({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(levene({ name: "main", op: "configure", groups: [[1, 2, 3, 4], [2, 4, 6, 8], [5, 5, 6, 7]], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<LeveneSpec, LeveneResult>("levene", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LeveneSpec, LeveneResult>("levene", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<LeveneSpec, LeveneResult>("levene", { name: "other", op: "configure", groups: [[1, 2, 3, 4], [2, 4, 6, 8], [5, 5, 6, 7]], alpha: 0 })));
    lines.push(`clean ${describe(levene({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(levene({ name: "main", op: "configure", groups: [[1, 2, 3, 4], [2, 4, 6, 8], [5, 5, 6, 7]], alpha: 0.05 })));
    const g = gate({ question: "finish levene?" });
    const status = levene({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
