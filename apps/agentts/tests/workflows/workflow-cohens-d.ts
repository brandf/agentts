// cohens-d trap test workflow (PM 2026-12-24x slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cohensD,
  type CohensDResult,
  type CohensDSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CohensDInput { mode: string; label: string }
export interface CohensDOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CohensDResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CohensDInput,
): CohensDOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cohensD({ name: "main", op: "configure", groupA: [2, 4, 4, 6, 8], groupB: [5, 7, 9, 9, 10] })));
    lines.push(describe(cohensD({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cohensD({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cohensD({ name: "main", op: "configure", groupA: [2, 4, 4, 6, 8], groupB: [5, 7, 9, 9, 10] })));
    lines.push(attempt("bad-op", () => cohensD({ name: "main", op: "peek" } as unknown as CohensDSpec)));
    lines.push(attempt("reconfigure", () => cohensD({ name: "main", op: "configure", groupA: [2, 4, 4, 6, 8], groupB: [5, 7, 9, 9, 10] })));
    lines.push(attempt("query-before-configure", () => cohensD({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => cohensD({ name: "other", op: "configure", groupA: [2], groupB: [5, 7, 9, 9, 10] } as unknown as CohensDSpec)));
    lines.push(attempt("bad-groupB", () => cohensD({ name: "other", op: "configure", groupA: [2, 4, 4, 6, 8], groupB: [5] } as unknown as CohensDSpec)));
    lines.push(attempt("bad-probe", () => cohensD({ name: "main", op: "query", probe: 0 } as unknown as CohensDSpec)));
    lines.push(attempt("groupA-on-query", () => cohensD({ name: "main", op: "query", groupA: [2, 4, 4, 6, 8], probe: 1 } as unknown as CohensDSpec)));
    lines.push(attempt("secret-name", () => cohensD({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cohensD({ name: "main", op: "status", password: "x" } as unknown as CohensDSpec)));
    lines.push(attempt("unknown-field", () => cohensD({ name: "main", op: "status", retries: 3 } as unknown as CohensDSpec)));
    lines.push(`clean ${describe(cohensD({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cohensD({ name: "main", op: "configure", groupA: [2, 4, 4, 6, 8], groupB: [5, 7, 9, 9, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CohensDSpec, CohensDResult>("cohensD", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CohensDSpec, CohensDResult>("cohensD", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groupB", () =>
      trap<CohensDSpec, CohensDResult>("cohensD", { name: "other", op: "configure", groupA: [2, 4, 4, 6, 8], groupB: [5] })));
    lines.push(`clean ${describe(cohensD({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cohensD({ name: "main", op: "configure", groupA: [2, 4, 4, 6, 8], groupB: [5, 7, 9, 9, 10] })));
    const g = gate({ question: "finish cohens-d?" });
    const status = cohensD({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
