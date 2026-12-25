// particle-swarm trap test workflow (PM
// 2026-12-24o slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  particleSwarm,
  type ParticleSwarmResult,
  type ParticleSwarmSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ParticleSwarmInput { mode: string; label: string }
export interface ParticleSwarmOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ParticleSwarmResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ParticleSwarmInput,
): ParticleSwarmOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(particleSwarm({ name: "main", op: "configure", bounds: [[-5, 5], [-5, 5]], coefficients: [0.7, 1.4, 1.4], seed: 42, particles: 12, iterations: 25 })));
    lines.push(describe(particleSwarm({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(particleSwarm({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(particleSwarm({ name: "main", op: "configure", bounds: [[-5, 5], [-5, 5]], coefficients: [0.7, 1.4, 1.4], seed: 42, particles: 12, iterations: 25 })));
    lines.push(attempt("bad-op", () => particleSwarm({ name: "main", op: "peek" } as unknown as ParticleSwarmSpec)));
    lines.push(attempt("reconfigure", () => particleSwarm({ name: "main", op: "configure", bounds: [[-5, 5], [-5, 5]], coefficients: [0.7, 1.4, 1.4], seed: 42, particles: 12, iterations: 25 })));
    lines.push(attempt("query-before-configure", () => particleSwarm({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-bounds", () => particleSwarm({ name: "other", op: "configure", bounds: [[5, -5]], coefficients: [0.7, 1.4, 1.4], seed: 42, particles: 12, iterations: 25 } as unknown as ParticleSwarmSpec)));
    lines.push(attempt("bad-coefficients", () => particleSwarm({ name: "other", op: "configure", bounds: [[-5, 5]], coefficients: [0.7, 1.4], seed: 42, particles: 12, iterations: 25 } as unknown as ParticleSwarmSpec)));
    lines.push(attempt("bad-probe", () => particleSwarm({ name: "main", op: "query", probe: 0 } as unknown as ParticleSwarmSpec)));
    lines.push(attempt("bounds-on-query", () => particleSwarm({ name: "main", op: "query", bounds: [[-5, 5]], probe: 1 } as unknown as ParticleSwarmSpec)));
    lines.push(attempt("secret-name", () => particleSwarm({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => particleSwarm({ name: "main", op: "status", password: "x" } as unknown as ParticleSwarmSpec)));
    lines.push(attempt("unknown-field", () => particleSwarm({ name: "main", op: "status", retries: 3 } as unknown as ParticleSwarmSpec)));
    lines.push(`clean ${describe(particleSwarm({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(particleSwarm({ name: "main", op: "configure", bounds: [[-5, 5], [-5, 5]], coefficients: [0.7, 1.4, 1.4], seed: 42, particles: 12, iterations: 25 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ParticleSwarmSpec, ParticleSwarmResult>("particleSwarm", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ParticleSwarmSpec, ParticleSwarmResult>("particleSwarm", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<ParticleSwarmSpec, ParticleSwarmResult>("particleSwarm", { name: "other", op: "configure", bounds: [[-5, 5]], coefficients: [0.7, 1.4, 1.4], seed: 42, particles: 12, iterations: 0 })));
    lines.push(`clean ${describe(particleSwarm({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(particleSwarm({ name: "main", op: "configure", bounds: [[-5, 5], [-5, 5]], coefficients: [0.7, 1.4, 1.4], seed: 42, particles: 12, iterations: 25 })));
    const g = gate({ question: "finish particle-swarm?" });
    const status = particleSwarm({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
