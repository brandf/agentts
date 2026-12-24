// simulated-annealing trap test workflow (PM
// 2026-12-23u slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  simulatedAnnealing,
  type SimulatedAnnealingResult,
  type SimulatedAnnealingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SimulatedAnnealingInput { mode: string; label: string }
export interface SimulatedAnnealingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SimulatedAnnealingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:runs=${r.runs.join(";") || "-"}`;
}

export default function run(
  input: SimulatedAnnealingInput,
): SimulatedAnnealingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(simulatedAnnealing({ name: "anneal", op: "configure", seed: 7, start: -6, t0: 20, t1: 0.01, steps: 2000 })));
    lines.push(describe(simulatedAnnealing({ name: "anneal", op: "optimize" })));
    lines.push(describe(simulatedAnnealing({ name: "anneal", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(simulatedAnnealing({ name: "anneal", op: "configure", seed: 7, start: -6, t0: 20, t1: 0.01, steps: 2000 })));
    lines.push(attempt("bad-op", () => simulatedAnnealing({ name: "anneal", op: "peek" } as unknown as SimulatedAnnealingSpec)));
    lines.push(attempt("reconfigure", () => simulatedAnnealing({ name: "anneal", op: "configure", seed: 1, start: 0, t0: 10, t1: 1, steps: 10 })));
    lines.push(attempt("optimize-before-configure", () => simulatedAnnealing({ name: "fresh", op: "optimize" })));
    lines.push(attempt("bad-schedule", () => simulatedAnnealing({ name: "other", op: "configure", seed: 1, start: 0, t0: 1, t1: 10, steps: 10 })));
    lines.push(attempt("bad-steps", () => simulatedAnnealing({ name: "other", op: "configure", seed: 1, start: 0, t0: 10, t1: 1, steps: 0 })));
    lines.push(attempt("bad-start", () => simulatedAnnealing({ name: "other", op: "configure", seed: 1, start: 99, t0: 10, t1: 1, steps: 10 })));
    lines.push(attempt("t0-on-optimize", () => simulatedAnnealing({ name: "anneal", op: "optimize", t0: 5 })));
    lines.push(attempt("secret-name", () => simulatedAnnealing({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => simulatedAnnealing({ name: "anneal", op: "status", password: "x" } as unknown as SimulatedAnnealingSpec)));
    lines.push(attempt("unknown-field", () => simulatedAnnealing({ name: "anneal", op: "status", retries: 3 } as unknown as SimulatedAnnealingSpec)));
    lines.push(`clean ${describe(simulatedAnnealing({ name: "anneal", op: "optimize" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(simulatedAnnealing({ name: "anneal", op: "configure", seed: 7, start: -6, t0: 20, t1: 0.01, steps: 2000 })));
    lines.push(attempt("direct-garbage", () =>
      trap<SimulatedAnnealingSpec, SimulatedAnnealingResult>("simulatedAnnealing", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SimulatedAnnealingSpec, SimulatedAnnealingResult>("simulatedAnnealing", { name: "anneal", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-schedule", () =>
      trap<SimulatedAnnealingSpec, SimulatedAnnealingResult>("simulatedAnnealing", { name: "other", op: "configure", seed: 1, start: 0, t0: -1, t1: 0.5, steps: 10 })));
    lines.push(`clean ${describe(simulatedAnnealing({ name: "anneal", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(simulatedAnnealing({ name: "anneal", op: "configure", seed: 7, start: -6, t0: 20, t1: 0.01, steps: 2000 })));
    const g = gate({ question: "finish simulated-annealing?" });
    const status = simulatedAnnealing({ name: "anneal", op: "optimize" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
