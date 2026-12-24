// particle-filter trap test workflow (PM
// 2026-12-24h slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  particleFilter,
  type ParticleFilterResult,
  type ParticleFilterSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ParticleFilterInput { mode: string; label: string }
export interface ParticleFilterOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ParticleFilterResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ParticleFilterInput,
): ParticleFilterOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(particleFilter({ name: "main", op: "configure", particles: [-2, -1, 0, 1, 2, 3], observations: [0.8, 1.1], seed: 42 })));
    lines.push(describe(particleFilter({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(particleFilter({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(particleFilter({ name: "main", op: "configure", particles: [-2, -1, 0, 1, 2, 3], observations: [0.8, 1.1], seed: 42 })));
    lines.push(attempt("bad-op", () => particleFilter({ name: "main", op: "peek" } as unknown as ParticleFilterSpec)));
    lines.push(attempt("reconfigure", () => particleFilter({ name: "main", op: "configure", particles: [-2, -1, 0, 1, 2, 3], observations: [0.8, 1.1], seed: 42 })));
    lines.push(attempt("query-before-configure", () => particleFilter({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-particles", () => particleFilter({ name: "other", op: "configure", particles: [1], observations: [0.5], seed: 42 })));
    lines.push(attempt("bad-observations", () => particleFilter({ name: "other", op: "configure", particles: [0, 1], observations: [], seed: 42 })));
    lines.push(attempt("bad-seed", () => particleFilter({ name: "other", op: "configure", particles: [0, 1], observations: [0.5], seed: -1 })));
    lines.push(attempt("bad-probe", () => particleFilter({ name: "main", op: "query", probe: "x" } as unknown as ParticleFilterSpec)));
    lines.push(attempt("particles-on-query", () => particleFilter({ name: "main", op: "query", particles: [0, 1], probe: 1 })));
    lines.push(attempt("secret-name", () => particleFilter({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => particleFilter({ name: "main", op: "status", password: "x" } as unknown as ParticleFilterSpec)));
    lines.push(attempt("unknown-field", () => particleFilter({ name: "main", op: "status", retries: 3 } as unknown as ParticleFilterSpec)));
    lines.push(`clean ${describe(particleFilter({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(particleFilter({ name: "main", op: "configure", particles: [-2, -1, 0, 1, 2, 3], observations: [0.8, 1.1], seed: 42 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ParticleFilterSpec, ParticleFilterResult>("particleFilter", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ParticleFilterSpec, ParticleFilterResult>("particleFilter", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<ParticleFilterSpec, ParticleFilterResult>("particleFilter", { name: "other", op: "configure", particles: [0, 1], observations: [0.5], seed: -1 })));
    lines.push(`clean ${describe(particleFilter({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(particleFilter({ name: "main", op: "configure", particles: [-2, -1, 0, 1, 2, 3], observations: [0.8, 1.1], seed: 42 })));
    const g = gate({ question: "finish particle-filter?" });
    const status = particleFilter({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
