// metropolis-hastings trap test workflow (PM
// 2026-12-24s slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  metropolisHastings,
  type MetropolisHastingsResult,
  type MetropolisHastingsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MetropolisHastingsInput { mode: string; label: string }
export interface MetropolisHastingsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MetropolisHastingsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MetropolisHastingsInput,
): MetropolisHastingsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(metropolisHastings({ name: "main", op: "configure", means: [-2, 3], sds: [0.7, 1.1], weights: [0.4, 0.6], proposal: 1.2, iterations: 4000, seed: 42 })));
    lines.push(describe(metropolisHastings({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(metropolisHastings({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(metropolisHastings({ name: "main", op: "configure", means: [-2, 3], sds: [0.7, 1.1], weights: [0.4, 0.6], proposal: 1.2, iterations: 4000, seed: 42 })));
    lines.push(attempt("bad-op", () => metropolisHastings({ name: "main", op: "peek" } as unknown as MetropolisHastingsSpec)));
    lines.push(attempt("reconfigure", () => metropolisHastings({ name: "main", op: "configure", means: [-2, 3], sds: [0.7, 1.1], weights: [0.4, 0.6], proposal: 1.2, iterations: 4000, seed: 42 })));
    lines.push(attempt("query-before-configure", () => metropolisHastings({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-means", () => metropolisHastings({ name: "other", op: "configure", means: [], sds: [0.7, 1.1], weights: [0.4, 0.6], proposal: 1.2, iterations: 4000, seed: 42 } as unknown as MetropolisHastingsSpec)));
    lines.push(attempt("bad-sds", () => metropolisHastings({ name: "other", op: "configure", means: [-2, 3], sds: [0.7, -1.1], weights: [0.4, 0.6], proposal: 1.2, iterations: 4000, seed: 42 } as unknown as MetropolisHastingsSpec)));
    lines.push(attempt("bad-weights", () => metropolisHastings({ name: "other", op: "configure", means: [-2, 3], sds: [0.7, 1.1], weights: [0.4, 0], proposal: 1.2, iterations: 4000, seed: 42 } as unknown as MetropolisHastingsSpec)));
    lines.push(attempt("bad-proposal", () => metropolisHastings({ name: "other", op: "configure", means: [-2, 3], sds: [0.7, 1.1], weights: [0.4, 0.6], proposal: 0, iterations: 4000, seed: 42 } as unknown as MetropolisHastingsSpec)));
    lines.push(attempt("bad-iterations", () => metropolisHastings({ name: "other", op: "configure", means: [-2, 3], sds: [0.7, 1.1], weights: [0.4, 0.6], proposal: 1.2, iterations: 0, seed: 42 } as unknown as MetropolisHastingsSpec)));
    lines.push(attempt("bad-seed", () => metropolisHastings({ name: "other", op: "configure", means: [-2, 3], sds: [0.7, 1.1], weights: [0.4, 0.6], proposal: 1.2, iterations: 4000, seed: -1 } as unknown as MetropolisHastingsSpec)));
    lines.push(attempt("bad-probe", () => metropolisHastings({ name: "main", op: "query", probe: 0 } as unknown as MetropolisHastingsSpec)));
    lines.push(attempt("means-on-query", () => metropolisHastings({ name: "main", op: "query", means: [-2, 3], probe: 1 } as unknown as MetropolisHastingsSpec)));
    lines.push(attempt("secret-name", () => metropolisHastings({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => metropolisHastings({ name: "main", op: "status", password: "x" } as unknown as MetropolisHastingsSpec)));
    lines.push(attempt("unknown-field", () => metropolisHastings({ name: "main", op: "status", retries: 3 } as unknown as MetropolisHastingsSpec)));
    lines.push(`clean ${describe(metropolisHastings({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(metropolisHastings({ name: "main", op: "configure", means: [-2, 3], sds: [0.7, 1.1], weights: [0.4, 0.6], proposal: 1.2, iterations: 4000, seed: 42 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MetropolisHastingsSpec, MetropolisHastingsResult>("metropolisHastings", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MetropolisHastingsSpec, MetropolisHastingsResult>("metropolisHastings", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<MetropolisHastingsSpec, MetropolisHastingsResult>("metropolisHastings", { name: "other", op: "configure", means: [-2, 3], sds: [0.7, 1.1], weights: [0.4, 0.6], proposal: 1.2, iterations: 4000, seed: -1 })));
    lines.push(`clean ${describe(metropolisHastings({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(metropolisHastings({ name: "main", op: "configure", means: [-2, 3], sds: [0.7, 1.1], weights: [0.4, 0.6], proposal: 1.2, iterations: 4000, seed: 42 })));
    const g = gate({ question: "finish metropolis-hastings?" });
    const status = metropolisHastings({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
