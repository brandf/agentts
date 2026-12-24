// epsilon-greedy trap test workflow (PM
// 2026-12-24h slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  epsilonGreedy,
  type EpsilonGreedyResult,
  type EpsilonGreedySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EpsilonGreedyInput { mode: string; label: string }
export interface EpsilonGreedyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EpsilonGreedyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EpsilonGreedyInput,
): EpsilonGreedyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(epsilonGreedy({ name: "main", op: "configure", arms: ["alpha", "beta", "gamma", "delta"], rewards: [0.1, 0.5, 0.3, 0.9], pulls: [10, 5, 8, 2], epsilon: 0.25, seed: 42 })));
    lines.push(describe(epsilonGreedy({ name: "main", op: "query", step: 4 })));
    lines.push(describe(epsilonGreedy({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(epsilonGreedy({ name: "main", op: "configure", arms: ["alpha", "beta", "gamma", "delta"], rewards: [0.1, 0.5, 0.3, 0.9], pulls: [10, 5, 8, 2], epsilon: 0.25, seed: 42 })));
    lines.push(attempt("bad-op", () => epsilonGreedy({ name: "main", op: "peek" } as unknown as EpsilonGreedySpec)));
    lines.push(attempt("reconfigure", () => epsilonGreedy({ name: "main", op: "configure", arms: ["alpha", "beta", "gamma", "delta"], rewards: [0.1, 0.5, 0.3, 0.9], pulls: [10, 5, 8, 2], epsilon: 0.25, seed: 42 })));
    lines.push(attempt("query-before-configure", () => epsilonGreedy({ name: "fresh", op: "query", step: 4 })));
    lines.push(attempt("bad-arms", () => epsilonGreedy({ name: "other", op: "configure", arms: ["alpha", "alpha"], rewards: [0.1, 0.2], pulls: [1, 1], epsilon: 0.25, seed: 42 })));
    lines.push(attempt("bad-rewards", () => epsilonGreedy({ name: "other", op: "configure", arms: ["alpha", "beta"], rewards: [0.1], pulls: [1, 1], epsilon: 0.25, seed: 42 })));
    lines.push(attempt("bad-pulls", () => epsilonGreedy({ name: "other", op: "configure", arms: ["alpha", "beta"], rewards: [0.1, 0.2], pulls: [1, -1], epsilon: 0.25, seed: 42 })));
    lines.push(attempt("bad-epsilon", () => epsilonGreedy({ name: "other", op: "configure", arms: ["alpha", "beta"], rewards: [0.1, 0.2], pulls: [1, 1], epsilon: 1.5, seed: 42 })));
    lines.push(attempt("bad-seed", () => epsilonGreedy({ name: "other", op: "configure", arms: ["alpha", "beta"], rewards: [0.1, 0.2], pulls: [1, 1], epsilon: 0.25, seed: -1 })));
    lines.push(attempt("bad-step", () => epsilonGreedy({ name: "main", op: "query", step: 0 })));
    lines.push(attempt("arms-on-query", () => epsilonGreedy({ name: "main", op: "query", arms: ["alpha", "beta"], step: 4 })));
    lines.push(attempt("secret-name", () => epsilonGreedy({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => epsilonGreedy({ name: "main", op: "status", password: "x" } as unknown as EpsilonGreedySpec)));
    lines.push(attempt("unknown-field", () => epsilonGreedy({ name: "main", op: "status", retries: 3 } as unknown as EpsilonGreedySpec)));
    lines.push(`clean ${describe(epsilonGreedy({ name: "main", op: "query", step: 4 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(epsilonGreedy({ name: "main", op: "configure", arms: ["alpha", "beta", "gamma", "delta"], rewards: [0.1, 0.5, 0.3, 0.9], pulls: [10, 5, 8, 2], epsilon: 0.25, seed: 42 })));
    lines.push(attempt("direct-garbage", () =>
      trap<EpsilonGreedySpec, EpsilonGreedyResult>("epsilonGreedy", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EpsilonGreedySpec, EpsilonGreedyResult>("epsilonGreedy", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<EpsilonGreedySpec, EpsilonGreedyResult>("epsilonGreedy", { name: "other", op: "configure", arms: ["alpha", "beta"], rewards: [0.1, 0.2], pulls: [1, 1], epsilon: 0.25, seed: -1 })));
    lines.push(`clean ${describe(epsilonGreedy({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(epsilonGreedy({ name: "main", op: "configure", arms: ["alpha", "beta", "gamma", "delta"], rewards: [0.1, 0.5, 0.3, 0.9], pulls: [10, 5, 8, 2], epsilon: 0.25, seed: 42 })));
    const g = gate({ question: "finish epsilon-greedy?" });
    const status = epsilonGreedy({ name: "main", op: "query", step: 4 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
