// rarefaction-richness trap test workflow (sequence 2026-12-25t slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rarefactionRichness,
  type RarefactionRichnessResult,
  type RarefactionRichnessSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RarefactionRichnessInput { mode: string; label: string }
export interface RarefactionRichnessOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RarefactionRichnessResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RarefactionRichnessInput,
): RarefactionRichnessOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rarefactionRichness({ name: "main", op: "configure", counts: [10, 20, 30, 40], subsample: 10 })));
    lines.push(describe(rarefactionRichness({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(rarefactionRichness({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rarefactionRichness({ name: "main", op: "configure", counts: [10, 20, 30, 40], subsample: 10 })));
    lines.push(attempt("bad-op", () => rarefactionRichness({ name: "main", op: "peek" } as unknown as RarefactionRichnessSpec)));
    lines.push(attempt("reconfigure", () => rarefactionRichness({ name: "main", op: "configure", counts: [10, 20, 30, 40], subsample: 10 })));
    lines.push(attempt("query-before-configure", () => rarefactionRichness({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => rarefactionRichness({ name: "other", op: "configure", counts: [], subsample: 10 } as unknown as RarefactionRichnessSpec)));
    lines.push(attempt("bad-subsample", () => rarefactionRichness({ name: "other", op: "configure", counts: [10, 20, 30, 40], subsample: 0 } as unknown as RarefactionRichnessSpec)));
    lines.push(attempt("bad-probe", () => rarefactionRichness({ name: "main", op: "query", probe: 0 } as unknown as RarefactionRichnessSpec)));
    lines.push(attempt("counts-on-query", () => rarefactionRichness({ name: "main", op: "query", counts: [10, 20, 30, 40], probe: 1 } as unknown as RarefactionRichnessSpec)));
    lines.push(attempt("secret-name", () => rarefactionRichness({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rarefactionRichness({ name: "main", op: "status", password: "x" } as unknown as RarefactionRichnessSpec)));
    lines.push(attempt("unknown-field", () => rarefactionRichness({ name: "main", op: "status", retries: 3 } as unknown as RarefactionRichnessSpec)));
    lines.push(`clean ${describe(rarefactionRichness({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rarefactionRichness({ name: "main", op: "configure", counts: [10, 20, 30, 40], subsample: 10 })));
    lines.push(attempt("direct-garbage", () =>
      trap<RarefactionRichnessSpec, RarefactionRichnessResult>("rarefactionRichness", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RarefactionRichnessSpec, RarefactionRichnessResult>("rarefactionRichness", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-subsample", () =>
      trap<RarefactionRichnessSpec, RarefactionRichnessResult>("rarefactionRichness", { name: "other", op: "configure", counts: [10, 20, 30, 40], subsample: 0 })));
    lines.push(`clean ${describe(rarefactionRichness({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rarefactionRichness({ name: "main", op: "configure", counts: [10, 20, 30, 40], subsample: 10 })));
    const g = gate({ question: "finish rarefaction-richness?" });
    const status = rarefactionRichness({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
