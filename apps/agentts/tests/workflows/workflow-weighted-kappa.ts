// weighted-kappa trap test workflow (PM 2026-12-25j slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  weightedKappa,
  type WeightedKappaResult,
  type WeightedKappaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WeightedKappaInput { mode: string; label: string }
export interface WeightedKappaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WeightedKappaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WeightedKappaInput,
): WeightedKappaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(weightedKappa({ name: "main", op: "configure", confusion: [[20, 5, 0], [3, 15, 2], [0, 4, 10]] })));
    lines.push(describe(weightedKappa({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(weightedKappa({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(weightedKappa({ name: "main", op: "configure", confusion: [[20, 5, 0], [3, 15, 2], [0, 4, 10]] })));
    lines.push(attempt("bad-op", () => weightedKappa({ name: "main", op: "peek" } as unknown as WeightedKappaSpec)));
    lines.push(attempt("reconfigure", () => weightedKappa({ name: "main", op: "configure", confusion: [[20, 5, 0], [3, 15, 2], [0, 4, 10]] })));
    lines.push(attempt("query-before-configure", () => weightedKappa({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-confusion", () => weightedKappa({ name: "other", op: "configure", confusion: [[1]] } as unknown as WeightedKappaSpec)));
    lines.push(attempt("bad-probe", () => weightedKappa({ name: "main", op: "query", probe: 0 } as unknown as WeightedKappaSpec)));
    lines.push(attempt("confusion-on-query", () => weightedKappa({ name: "main", op: "query", confusion: [[20, 5, 0], [3, 15, 2], [0, 4, 10]], probe: 1 } as unknown as WeightedKappaSpec)));
    lines.push(attempt("secret-name", () => weightedKappa({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => weightedKappa({ name: "main", op: "status", password: "x" } as unknown as WeightedKappaSpec)));
    lines.push(attempt("unknown-field", () => weightedKappa({ name: "main", op: "status", retries: 3 } as unknown as WeightedKappaSpec)));
    lines.push(`clean ${describe(weightedKappa({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(weightedKappa({ name: "main", op: "configure", confusion: [[20, 5, 0], [3, 15, 2], [0, 4, 10]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WeightedKappaSpec, WeightedKappaResult>("weightedKappa", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WeightedKappaSpec, WeightedKappaResult>("weightedKappa", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-confusion", () =>
      trap<WeightedKappaSpec, WeightedKappaResult>("weightedKappa", { name: "other", op: "configure", confusion: [[1]] })));
    lines.push(`clean ${describe(weightedKappa({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(weightedKappa({ name: "main", op: "configure", confusion: [[20, 5, 0], [3, 15, 2], [0, 4, 10]] })));
    const g = gate({ question: "finish weighted-kappa?" });
    const status = weightedKappa({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
