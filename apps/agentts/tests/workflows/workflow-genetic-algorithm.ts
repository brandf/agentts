// genetic-algorithm trap test workflow (PM
// 2026-12-23w slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  geneticAlgorithm,
  type GeneticAlgorithmResult,
  type GeneticAlgorithmSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GeneticAlgorithmInput { mode: string; label: string }
export interface GeneticAlgorithmOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GeneticAlgorithmResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:evolutions=${r.evolutions.join(";") || "-"}`;
}

export default function run(
  input: GeneticAlgorithmInput,
): GeneticAlgorithmOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(geneticAlgorithm({ name: "main", op: "configure", seed: 42, population: 8, generations: 10, weights: [3, -2, 5, 1] })));
    lines.push(describe(geneticAlgorithm({ name: "main", op: "evolve" })));
    lines.push(describe(geneticAlgorithm({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(geneticAlgorithm({ name: "main", op: "configure", seed: 42, population: 8, generations: 10, weights: [3, -2, 5, 1] })));
    lines.push(attempt("bad-op", () => geneticAlgorithm({ name: "main", op: "peek" } as unknown as GeneticAlgorithmSpec)));
    lines.push(attempt("reconfigure", () => geneticAlgorithm({ name: "main", op: "configure", seed: 1, population: 4, generations: 2, weights: [1] })));
    lines.push(attempt("evolve-before-configure", () => geneticAlgorithm({ name: "fresh", op: "evolve" })));
    lines.push(attempt("empty-weights", () => geneticAlgorithm({ name: "other", op: "configure", seed: 1, population: 4, generations: 2, weights: [] })));
    lines.push(attempt("bad-population", () => geneticAlgorithm({ name: "other", op: "configure", seed: 1, population: 1, generations: 2, weights: [1] })));
    lines.push(attempt("seed-on-evolve", () => geneticAlgorithm({ name: "main", op: "evolve", seed: 1 })));
    lines.push(attempt("secret-name", () => geneticAlgorithm({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => geneticAlgorithm({ name: "main", op: "status", password: "x" } as unknown as GeneticAlgorithmSpec)));
    lines.push(attempt("unknown-field", () => geneticAlgorithm({ name: "main", op: "status", retries: 3 } as unknown as GeneticAlgorithmSpec)));

    lines.push(`clean ${describe(geneticAlgorithm({ name: "main", op: "evolve" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(geneticAlgorithm({ name: "main", op: "configure", seed: 42, population: 8, generations: 10, weights: [3, -2, 5, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GeneticAlgorithmSpec, GeneticAlgorithmResult>("geneticAlgorithm", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GeneticAlgorithmSpec, GeneticAlgorithmResult>("geneticAlgorithm", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-weights", () =>
      trap<GeneticAlgorithmSpec, GeneticAlgorithmResult>("geneticAlgorithm", { name: "other", op: "configure", seed: 1, population: 4, generations: 2, weights: "many" })));
    lines.push(`clean ${describe(geneticAlgorithm({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(geneticAlgorithm({ name: "main", op: "configure", seed: 42, population: 8, generations: 10, weights: [3, -2, 5, 1] })));
    const g = gate({ question: "finish genetic-algorithm?" });
    const status = geneticAlgorithm({ name: "main", op: "evolve" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
