// markov-chain trap test workflow (PM
// 2026-12-23t slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  markovChain,
  type MarkovChainResult,
  type MarkovChainSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MarkovChainInput { mode: string; label: string }
export interface MarkovChainOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MarkovChainResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:transitions=${r.transitions.join(";") || "-"}:predictions=${r.predictions.join(";") || "-"}`;
}

export default function run(
  input: MarkovChainInput,
): MarkovChainOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(markovChain({ name: "weather", op: "add-transition", from: "sunny", to: "sunny", count: 3 })));
    lines.push(describe(markovChain({ name: "weather", op: "add-transition", from: "sunny", to: "rainy", count: 1 })));
    lines.push(describe(markovChain({ name: "weather", op: "add-transition", from: "rainy", to: "sunny", count: 1 })));
    lines.push(describe(markovChain({ name: "weather", op: "add-transition", from: "rainy", to: "rainy", count: 1 })));
    lines.push(describe(markovChain({ name: "weather", op: "predict", state: "sunny", steps: 1 })));
    lines.push(describe(markovChain({ name: "weather", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(markovChain({ name: "weather", op: "add-transition", from: "sunny", to: "sunny", count: 3 })));
    lines.push(describe(markovChain({ name: "weather", op: "add-transition", from: "sunny", to: "rainy", count: 1 })));
    lines.push(attempt("bad-op", () => markovChain({ name: "weather", op: "peek" } as unknown as MarkovChainSpec)));
    lines.push(attempt("duplicate-transition", () => markovChain({ name: "weather", op: "add-transition", from: "sunny", to: "rainy", count: 5 })));
    lines.push(attempt("unknown-state", () => markovChain({ name: "weather", op: "predict", state: "snowy", steps: 1 })));
    lines.push(attempt("predict-empty", () => markovChain({ name: "fresh", op: "predict", state: "sunny", steps: 1 })));
    lines.push(attempt("bad-count", () => markovChain({ name: "weather", op: "add-transition", from: "rainy", to: "sunny", count: 0 })));
    lines.push(attempt("steps-on-add", () => markovChain({ name: "weather", op: "add-transition", from: "rainy", to: "sunny", count: 1, steps: 2 })));
    lines.push(attempt("secret-name", () => markovChain({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => markovChain({ name: "weather", op: "status", password: "x" } as unknown as MarkovChainSpec)));
    lines.push(attempt("unknown-field", () => markovChain({ name: "weather", op: "status", retries: 3 } as unknown as MarkovChainSpec)));
    lines.push(`clean ${describe(markovChain({ name: "weather", op: "predict", state: "sunny", steps: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(markovChain({ name: "weather", op: "add-transition", from: "sunny", to: "rainy", count: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MarkovChainSpec, MarkovChainResult>("markovChain", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MarkovChainSpec, MarkovChainResult>("markovChain", { name: "weather", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-count-garbage", () =>
      trap<MarkovChainSpec, MarkovChainResult>("markovChain", { name: "weather", op: "add-transition", from: "rainy", to: "sunny", count: "many" })));
    lines.push(`clean ${describe(markovChain({ name: "weather", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(markovChain({ name: "weather", op: "add-transition", from: "sunny", to: "sunny", count: 3 })));
    lines.push(describe(markovChain({ name: "weather", op: "add-transition", from: "sunny", to: "rainy", count: 1 })));
    const g = gate({ question: "finish markov-chain?" });
    const status = markovChain({ name: "weather", op: "predict", state: "sunny", steps: 1 });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
