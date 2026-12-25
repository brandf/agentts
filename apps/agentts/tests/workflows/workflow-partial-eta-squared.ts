// partial-eta-squared trap test workflow (PM 2026-12-24z slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  partialEtaSquared,
  type PartialEtaSquaredResult,
  type PartialEtaSquaredSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PartialEtaSquaredInput { mode: string; label: string }
export interface PartialEtaSquaredOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PartialEtaSquaredResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PartialEtaSquaredInput,
): PartialEtaSquaredOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(partialEtaSquared({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    lines.push(describe(partialEtaSquared({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(partialEtaSquared({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(partialEtaSquared({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    lines.push(attempt("bad-op", () => partialEtaSquared({ name: "main", op: "peek" } as unknown as PartialEtaSquaredSpec)));
    lines.push(attempt("reconfigure", () => partialEtaSquared({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    lines.push(attempt("query-before-configure", () => partialEtaSquared({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groups", () => partialEtaSquared({ name: "other", op: "configure", groups: [[1, 2]] } as unknown as PartialEtaSquaredSpec)));
    lines.push(attempt("bad-probe", () => partialEtaSquared({ name: "main", op: "query", probe: 0 } as unknown as PartialEtaSquaredSpec)));
    lines.push(attempt("groups-on-query", () => partialEtaSquared({ name: "main", op: "query", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]], probe: 1 } as unknown as PartialEtaSquaredSpec)));
    lines.push(attempt("secret-name", () => partialEtaSquared({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => partialEtaSquared({ name: "main", op: "status", password: "x" } as unknown as PartialEtaSquaredSpec)));
    lines.push(attempt("unknown-field", () => partialEtaSquared({ name: "main", op: "status", retries: 3 } as unknown as PartialEtaSquaredSpec)));
    lines.push(`clean ${describe(partialEtaSquared({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(partialEtaSquared({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PartialEtaSquaredSpec, PartialEtaSquaredResult>("partialEtaSquared", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PartialEtaSquaredSpec, PartialEtaSquaredResult>("partialEtaSquared", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groups", () =>
      trap<PartialEtaSquaredSpec, PartialEtaSquaredResult>("partialEtaSquared", { name: "other", op: "configure", groups: [[1, 2]] })));
    lines.push(`clean ${describe(partialEtaSquared({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(partialEtaSquared({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    const g = gate({ question: "finish partial-eta-squared?" });
    const status = partialEtaSquared({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
