// cma-es trap test workflow (PM 2026-12-24t slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cmaEs,
  type CmaEsResult,
  type CmaEsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CmaEsInput { mode: string; label: string }
export interface CmaEsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CmaEsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CmaEsInput,
): CmaEsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cmaEs({ name: "main", op: "configure", weights: [1, 10, 100], mean: [3, -2, 1], sigma: 0.5, population: 12, iterations: 20, seed: 5 })));
    lines.push(describe(cmaEs({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cmaEs({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cmaEs({ name: "main", op: "configure", weights: [1, 10, 100], mean: [3, -2, 1], sigma: 0.5, population: 12, iterations: 20, seed: 5 })));
    lines.push(attempt("bad-op", () => cmaEs({ name: "main", op: "peek" } as unknown as CmaEsSpec)));
    lines.push(attempt("reconfigure", () => cmaEs({ name: "main", op: "configure", weights: [1, 10, 100], mean: [3, -2, 1], sigma: 0.5, population: 12, iterations: 20, seed: 5 })));
    lines.push(attempt("query-before-configure", () => cmaEs({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-weights", () => cmaEs({ name: "other", op: "configure", weights: [1, 0, 100], mean: [3, -2, 1], sigma: 0.5, population: 12, iterations: 20, seed: 5 } as unknown as CmaEsSpec)));
    lines.push(attempt("bad-mean", () => cmaEs({ name: "other", op: "configure", weights: [1, 10, 100], mean: [3, -2], sigma: 0.5, population: 12, iterations: 20, seed: 5 } as unknown as CmaEsSpec)));
    lines.push(attempt("bad-sigma", () => cmaEs({ name: "other", op: "configure", weights: [1, 10, 100], mean: [3, -2, 1], sigma: 0, population: 12, iterations: 20, seed: 5 } as unknown as CmaEsSpec)));
    lines.push(attempt("bad-population", () => cmaEs({ name: "other", op: "configure", weights: [1, 10, 100], mean: [3, -2, 1], sigma: 0.5, population: 3, iterations: 20, seed: 5 } as unknown as CmaEsSpec)));
    lines.push(attempt("bad-iterations", () => cmaEs({ name: "other", op: "configure", weights: [1, 10, 100], mean: [3, -2, 1], sigma: 0.5, population: 12, iterations: 0, seed: 5 } as unknown as CmaEsSpec)));
    lines.push(attempt("bad-seed", () => cmaEs({ name: "other", op: "configure", weights: [1, 10, 100], mean: [3, -2, 1], sigma: 0.5, population: 12, iterations: 20, seed: -1 } as unknown as CmaEsSpec)));
    lines.push(attempt("bad-probe", () => cmaEs({ name: "main", op: "query", probe: 0 } as unknown as CmaEsSpec)));
    lines.push(attempt("weights-on-query", () => cmaEs({ name: "main", op: "query", weights: [1, 10, 100], probe: 1 } as unknown as CmaEsSpec)));
    lines.push(attempt("secret-name", () => cmaEs({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cmaEs({ name: "main", op: "status", password: "x" } as unknown as CmaEsSpec)));
    lines.push(attempt("unknown-field", () => cmaEs({ name: "main", op: "status", retries: 3 } as unknown as CmaEsSpec)));
    lines.push(`clean ${describe(cmaEs({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cmaEs({ name: "main", op: "configure", weights: [1, 10, 100], mean: [3, -2, 1], sigma: 0.5, population: 12, iterations: 20, seed: 5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CmaEsSpec, CmaEsResult>("cmaEs", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CmaEsSpec, CmaEsResult>("cmaEs", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<CmaEsSpec, CmaEsResult>("cmaEs", { name: "other", op: "configure", weights: [1, 10, 100], mean: [3, -2, 1], sigma: 0.5, population: 12, iterations: 20, seed: -1 })));
    lines.push(`clean ${describe(cmaEs({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cmaEs({ name: "main", op: "configure", weights: [1, 10, 100], mean: [3, -2, 1], sigma: 0.5, population: 12, iterations: 20, seed: 5 })));
    const g = gate({ question: "finish cma-es?" });
    const status = cmaEs({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
