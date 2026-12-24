// q-learning trap test workflow (PM
// 2026-12-23v slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  qLearning,
  type QLearningResult,
  type QLearningSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface QLearningInput { mode: string; label: string }
export interface QLearningOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: QLearningResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:updates=${r.updates.join(";") || "-"}`;
}

export default function run(
  input: QLearningInput,
): QLearningOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(qLearning({ name: "agent", op: "configure", states: ["s0", "s1"], actions: ["left", "right"], alpha: 0.5, gamma: 0.9 })));
    lines.push(describe(qLearning({ name: "agent", op: "update", state: "s0", action: "right", reward: 10, nextState: "s1" })));
    lines.push(describe(qLearning({ name: "agent", op: "update", state: "s1", action: "right", reward: 0, nextState: "s1" })));
    lines.push(describe(qLearning({ name: "agent", op: "update", state: "s0", action: "right", reward: 10, nextState: "s1" })));
    lines.push(describe(qLearning({ name: "agent", op: "update", state: "s1", action: "left", reward: 2, nextState: "s0" })));
    lines.push(describe(qLearning({ name: "agent", op: "policy" })));
    lines.push(describe(qLearning({ name: "agent", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(qLearning({ name: "agent", op: "configure", states: ["s0", "s1"], actions: ["left", "right"], alpha: 0.5, gamma: 0.9 })));
    lines.push(attempt("bad-op", () => qLearning({ name: "agent", op: "peek" } as unknown as QLearningSpec)));
    lines.push(attempt("reconfigure", () => qLearning({ name: "agent", op: "configure", states: ["s0"], actions: ["left"], alpha: 0.5, gamma: 0.9 })));
    lines.push(attempt("update-before-configure", () => qLearning({ name: "fresh", op: "update", state: "s0", action: "left", reward: 1, nextState: "s0" })));
    lines.push(attempt("unknown-state", () => qLearning({ name: "agent", op: "update", state: "s9", action: "left", reward: 1, nextState: "s0" })));
    lines.push(attempt("unknown-action", () => qLearning({ name: "agent", op: "update", state: "s0", action: "jump", reward: 1, nextState: "s0" })));
    lines.push(attempt("bad-alpha", () => qLearning({ name: "other", op: "configure", states: ["s0"], actions: ["left"], alpha: 0, gamma: 0.9 })));
    lines.push(attempt("bad-gamma", () => qLearning({ name: "other", op: "configure", states: ["s0"], actions: ["left"], alpha: 0.5, gamma: 1 })));
    lines.push(attempt("reward-on-policy", () => qLearning({ name: "agent", op: "policy", reward: 1 })));
    lines.push(attempt("secret-name", () => qLearning({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => qLearning({ name: "agent", op: "status", password: "x" } as unknown as QLearningSpec)));
    lines.push(attempt("unknown-field", () => qLearning({ name: "agent", op: "status", retries: 3 } as unknown as QLearningSpec)));
    lines.push(`clean ${describe(qLearning({ name: "agent", op: "update", state: "s0", action: "right", reward: 10, nextState: "s1" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(qLearning({ name: "agent", op: "configure", states: ["s0", "s1"], actions: ["left", "right"], alpha: 0.5, gamma: 0.9 })));
    lines.push(attempt("direct-garbage", () =>
      trap<QLearningSpec, QLearningResult>("qLearning", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<QLearningSpec, QLearningResult>("qLearning", { name: "agent", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<QLearningSpec, QLearningResult>("qLearning", { name: "other", op: "configure", states: ["s0"], actions: ["left"], alpha: "fast", gamma: 0.9 })));
    lines.push(`clean ${describe(qLearning({ name: "agent", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(qLearning({ name: "agent", op: "configure", states: ["s0", "s1"], actions: ["left", "right"], alpha: 0.5, gamma: 0.9 })));
    lines.push(describe(qLearning({ name: "agent", op: "update", state: "s0", action: "right", reward: 10, nextState: "s1" })));
    const g = gate({ question: "finish q-learning?" });
    const status = qLearning({ name: "agent", op: "policy" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
