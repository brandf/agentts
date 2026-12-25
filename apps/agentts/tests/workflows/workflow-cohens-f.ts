// cohens-f trap test workflow (PM 2026-12-25a slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cohensF,
  type CohensFResult,
  type CohensFSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CohensFInput { mode: string; label: string }
export interface CohensFOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CohensFResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CohensFInput,
): CohensFOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cohensF({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    lines.push(describe(cohensF({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cohensF({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cohensF({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    lines.push(attempt("bad-op", () => cohensF({ name: "main", op: "peek" } as unknown as CohensFSpec)));
    lines.push(attempt("reconfigure", () => cohensF({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    lines.push(attempt("query-before-configure", () => cohensF({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groups", () => cohensF({ name: "other", op: "configure", groups: [[1, 2]] } as unknown as CohensFSpec)));
    lines.push(attempt("bad-probe", () => cohensF({ name: "main", op: "query", probe: 0 } as unknown as CohensFSpec)));
    lines.push(attempt("groups-on-query", () => cohensF({ name: "main", op: "query", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]], probe: 1 } as unknown as CohensFSpec)));
    lines.push(attempt("secret-name", () => cohensF({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cohensF({ name: "main", op: "status", password: "x" } as unknown as CohensFSpec)));
    lines.push(attempt("unknown-field", () => cohensF({ name: "main", op: "status", retries: 3 } as unknown as CohensFSpec)));
    lines.push(`clean ${describe(cohensF({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cohensF({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CohensFSpec, CohensFResult>("cohensF", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CohensFSpec, CohensFResult>("cohensF", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groups", () =>
      trap<CohensFSpec, CohensFResult>("cohensF", { name: "other", op: "configure", groups: [[1, 2]] })));
    lines.push(`clean ${describe(cohensF({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cohensF({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    const g = gate({ question: "finish cohens-f?" });
    const status = cohensF({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
