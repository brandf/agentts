// cohens-w trap test workflow (PM 2026-12-25e slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cohensW,
  type CohensWResult,
  type CohensWSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CohensWInput { mode: string; label: string }
export interface CohensWOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CohensWResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CohensWInput,
): CohensWOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cohensW({ name: "main", op: "configure", observed: [0.5, 0.3, 0.2], expected: [0.4, 0.4, 0.2] })));
    lines.push(describe(cohensW({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cohensW({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cohensW({ name: "main", op: "configure", observed: [0.5, 0.3, 0.2], expected: [0.4, 0.4, 0.2] })));
    lines.push(attempt("bad-op", () => cohensW({ name: "main", op: "peek" } as unknown as CohensWSpec)));
    lines.push(attempt("reconfigure", () => cohensW({ name: "main", op: "configure", observed: [0.5, 0.3, 0.2], expected: [0.4, 0.4, 0.2] })));
    lines.push(attempt("query-before-configure", () => cohensW({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-observed", () => cohensW({ name: "other", op: "configure", observed: [0.5], expected: [0.4, 0.4, 0.2] } as unknown as CohensWSpec)));
    lines.push(attempt("bad-expected", () => cohensW({ name: "other", op: "configure", observed: [0.5, 0.3, 0.2], expected: [0.4] } as unknown as CohensWSpec)));
    lines.push(attempt("bad-probe", () => cohensW({ name: "main", op: "query", probe: 0 } as unknown as CohensWSpec)));
    lines.push(attempt("observed-on-query", () => cohensW({ name: "main", op: "query", observed: [0.5, 0.3, 0.2], probe: 1 } as unknown as CohensWSpec)));
    lines.push(attempt("secret-name", () => cohensW({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cohensW({ name: "main", op: "status", password: "x" } as unknown as CohensWSpec)));
    lines.push(attempt("unknown-field", () => cohensW({ name: "main", op: "status", retries: 3 } as unknown as CohensWSpec)));
    lines.push(`clean ${describe(cohensW({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cohensW({ name: "main", op: "configure", observed: [0.5, 0.3, 0.2], expected: [0.4, 0.4, 0.2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CohensWSpec, CohensWResult>("cohensW", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CohensWSpec, CohensWResult>("cohensW", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-expected", () =>
      trap<CohensWSpec, CohensWResult>("cohensW", { name: "other", op: "configure", observed: [0.5, 0.3, 0.2], expected: [0.4] })));
    lines.push(`clean ${describe(cohensW({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cohensW({ name: "main", op: "configure", observed: [0.5, 0.3, 0.2], expected: [0.4, 0.4, 0.2] })));
    const g = gate({ question: "finish cohens-w?" });
    const status = cohensW({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
