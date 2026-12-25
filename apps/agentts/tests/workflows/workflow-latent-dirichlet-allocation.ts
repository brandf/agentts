// latent-dirichlet-allocation trap test workflow (PM
// 2026-12-24q slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  latentDirichletAllocation,
  type LatentDirichletAllocationResult,
  type LatentDirichletAllocationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LatentDirichletAllocationInput { mode: string; label: string }
export interface LatentDirichletAllocationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LatentDirichletAllocationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LatentDirichletAllocationInput,
): LatentDirichletAllocationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(latentDirichletAllocation({ name: "main", op: "configure", documents: [[5, 4, 0, 0, 1, 0], [4, 5, 1, 0, 0, 0], [0, 0, 1, 5, 4, 1], [0, 1, 0, 4, 5, 4]], topics: 2, alpha: 0.1, beta: 0.01, iterations: 50, seed: 42 })));
    lines.push(describe(latentDirichletAllocation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(latentDirichletAllocation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(latentDirichletAllocation({ name: "main", op: "configure", documents: [[5, 4, 0, 0, 1, 0], [4, 5, 1, 0, 0, 0], [0, 0, 1, 5, 4, 1], [0, 1, 0, 4, 5, 4]], topics: 2, alpha: 0.1, beta: 0.01, iterations: 50, seed: 42 })));
    lines.push(attempt("bad-op", () => latentDirichletAllocation({ name: "main", op: "peek" } as unknown as LatentDirichletAllocationSpec)));
    lines.push(attempt("reconfigure", () => latentDirichletAllocation({ name: "main", op: "configure", documents: [[5, 4, 0, 0, 1, 0], [4, 5, 1, 0, 0, 0], [0, 0, 1, 5, 4, 1], [0, 1, 0, 4, 5, 4]], topics: 2, alpha: 0.1, beta: 0.01, iterations: 50, seed: 42 })));
    lines.push(attempt("query-before-configure", () => latentDirichletAllocation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-documents", () => latentDirichletAllocation({ name: "other", op: "configure", documents: [[5, -1], [4, 5]], topics: 2, alpha: 0.1, beta: 0.01, iterations: 50, seed: 42 } as unknown as LatentDirichletAllocationSpec)));
    lines.push(attempt("bad-alpha", () => latentDirichletAllocation({ name: "other", op: "configure", documents: [[5, 4, 0, 0, 1, 0], [4, 5, 1, 0, 0, 0], [0, 0, 1, 5, 4, 1], [0, 1, 0, 4, 5, 4]], topics: 2, alpha: 0, beta: 0.01, iterations: 50, seed: 42 } as unknown as LatentDirichletAllocationSpec)));
    lines.push(attempt("bad-probe", () => latentDirichletAllocation({ name: "main", op: "query", probe: 0 } as unknown as LatentDirichletAllocationSpec)));
    lines.push(attempt("documents-on-query", () => latentDirichletAllocation({ name: "main", op: "query", documents: [[5, 4, 0, 0, 1, 0], [4, 5, 1, 0, 0, 0], [0, 0, 1, 5, 4, 1], [0, 1, 0, 4, 5, 4]], probe: 1 } as unknown as LatentDirichletAllocationSpec)));
    lines.push(attempt("secret-name", () => latentDirichletAllocation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => latentDirichletAllocation({ name: "main", op: "status", password: "x" } as unknown as LatentDirichletAllocationSpec)));
    lines.push(attempt("unknown-field", () => latentDirichletAllocation({ name: "main", op: "status", retries: 3 } as unknown as LatentDirichletAllocationSpec)));
    lines.push(`clean ${describe(latentDirichletAllocation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(latentDirichletAllocation({ name: "main", op: "configure", documents: [[5, 4, 0, 0, 1, 0], [4, 5, 1, 0, 0, 0], [0, 0, 1, 5, 4, 1], [0, 1, 0, 4, 5, 4]], topics: 2, alpha: 0.1, beta: 0.01, iterations: 50, seed: 42 })));
    lines.push(attempt("direct-garbage", () =>
      trap<LatentDirichletAllocationSpec, LatentDirichletAllocationResult>("latentDirichletAllocation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LatentDirichletAllocationSpec, LatentDirichletAllocationResult>("latentDirichletAllocation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<LatentDirichletAllocationSpec, LatentDirichletAllocationResult>("latentDirichletAllocation", { name: "other", op: "configure", documents: [[5, 4, 0, 0, 1, 0], [4, 5, 1, 0, 0, 0], [0, 0, 1, 5, 4, 1], [0, 1, 0, 4, 5, 4]], topics: 2, alpha: 0.1, beta: 0.01, iterations: 50, seed: -1 })));
    lines.push(`clean ${describe(latentDirichletAllocation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(latentDirichletAllocation({ name: "main", op: "configure", documents: [[5, 4, 0, 0, 1, 0], [4, 5, 1, 0, 0, 0], [0, 0, 1, 5, 4, 1], [0, 1, 0, 4, 5, 4]], topics: 2, alpha: 0.1, beta: 0.01, iterations: 50, seed: 42 })));
    const g = gate({ question: "finish latent-dirichlet-allocation?" });
    const status = latentDirichletAllocation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
