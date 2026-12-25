// cohens-h trap test workflow (PM 2026-12-25d slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cohensH,
  type CohensHResult,
  type CohensHSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CohensHInput { mode: string; label: string }
export interface CohensHOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CohensHResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CohensHInput,
): CohensHOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cohensH({ name: "main", op: "configure", proportion1: 0.6, proportion2: 0.4 })));
    lines.push(describe(cohensH({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cohensH({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cohensH({ name: "main", op: "configure", proportion1: 0.6, proportion2: 0.4 })));
    lines.push(attempt("bad-op", () => cohensH({ name: "main", op: "peek" } as unknown as CohensHSpec)));
    lines.push(attempt("reconfigure", () => cohensH({ name: "main", op: "configure", proportion1: 0.6, proportion2: 0.4 })));
    lines.push(attempt("query-before-configure", () => cohensH({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-proportion1", () => cohensH({ name: "other", op: "configure", proportion1: 2, proportion2: 0.4 } as unknown as CohensHSpec)));
    lines.push(attempt("bad-proportion2", () => cohensH({ name: "other", op: "configure", proportion1: 0.6, proportion2: 2 } as unknown as CohensHSpec)));
    lines.push(attempt("bad-probe", () => cohensH({ name: "main", op: "query", probe: 0 } as unknown as CohensHSpec)));
    lines.push(attempt("proportion1-on-query", () => cohensH({ name: "main", op: "query", proportion1: 0.6, probe: 1 } as unknown as CohensHSpec)));
    lines.push(attempt("secret-name", () => cohensH({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cohensH({ name: "main", op: "status", password: "x" } as unknown as CohensHSpec)));
    lines.push(attempt("unknown-field", () => cohensH({ name: "main", op: "status", retries: 3 } as unknown as CohensHSpec)));
    lines.push(`clean ${describe(cohensH({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cohensH({ name: "main", op: "configure", proportion1: 0.6, proportion2: 0.4 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CohensHSpec, CohensHResult>("cohensH", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CohensHSpec, CohensHResult>("cohensH", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-proportion2", () =>
      trap<CohensHSpec, CohensHResult>("cohensH", { name: "other", op: "configure", proportion1: 0.6, proportion2: 2 })));
    lines.push(`clean ${describe(cohensH({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cohensH({ name: "main", op: "configure", proportion1: 0.6, proportion2: 0.4 })));
    const g = gate({ question: "finish cohens-h?" });
    const status = cohensH({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
