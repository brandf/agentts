// epsilon-squared trap test workflow (PM 2026-12-24z slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  epsilonSquared,
  type EpsilonSquaredResult,
  type EpsilonSquaredSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EpsilonSquaredInput { mode: string; label: string }
export interface EpsilonSquaredOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EpsilonSquaredResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EpsilonSquaredInput,
): EpsilonSquaredOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(epsilonSquared({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    lines.push(describe(epsilonSquared({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(epsilonSquared({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(epsilonSquared({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    lines.push(attempt("bad-op", () => epsilonSquared({ name: "main", op: "peek" } as unknown as EpsilonSquaredSpec)));
    lines.push(attempt("reconfigure", () => epsilonSquared({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    lines.push(attempt("query-before-configure", () => epsilonSquared({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groups", () => epsilonSquared({ name: "other", op: "configure", groups: [[1, 2]] } as unknown as EpsilonSquaredSpec)));
    lines.push(attempt("bad-probe", () => epsilonSquared({ name: "main", op: "query", probe: 0 } as unknown as EpsilonSquaredSpec)));
    lines.push(attempt("groups-on-query", () => epsilonSquared({ name: "main", op: "query", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]], probe: 1 } as unknown as EpsilonSquaredSpec)));
    lines.push(attempt("secret-name", () => epsilonSquared({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => epsilonSquared({ name: "main", op: "status", password: "x" } as unknown as EpsilonSquaredSpec)));
    lines.push(attempt("unknown-field", () => epsilonSquared({ name: "main", op: "status", retries: 3 } as unknown as EpsilonSquaredSpec)));
    lines.push(`clean ${describe(epsilonSquared({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(epsilonSquared({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EpsilonSquaredSpec, EpsilonSquaredResult>("epsilonSquared", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EpsilonSquaredSpec, EpsilonSquaredResult>("epsilonSquared", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groups", () =>
      trap<EpsilonSquaredSpec, EpsilonSquaredResult>("epsilonSquared", { name: "other", op: "configure", groups: [[1, 2]] })));
    lines.push(`clean ${describe(epsilonSquared({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(epsilonSquared({ name: "main", op: "configure", groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] })));
    const g = gate({ question: "finish epsilon-squared?" });
    const status = epsilonSquared({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
