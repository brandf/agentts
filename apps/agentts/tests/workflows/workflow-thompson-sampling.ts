// thompson-sampling trap test workflow (PM
// 2026-12-23v slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  thompsonSampling,
  type ThompsonSamplingResult,
  type ThompsonSamplingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ThompsonSamplingInput { mode: string; label: string }
export interface ThompsonSamplingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ThompsonSamplingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:arms=${r.arms.join(";") || "-"}:samples=${r.samples.join(";") || "-"}`;
}

export default function run(
  input: ThompsonSamplingInput,
): ThompsonSamplingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(thompsonSampling({ name: "bandit", op: "add-arm", arm: "a" })));
    lines.push(describe(thompsonSampling({ name: "bandit", op: "add-arm", arm: "b" })));
    lines.push(describe(thompsonSampling({ name: "bandit", op: "record", arm: "a", outcome: 1 })));
    lines.push(describe(thompsonSampling({ name: "bandit", op: "record", arm: "a", outcome: 1 })));
    lines.push(describe(thompsonSampling({ name: "bandit", op: "record", arm: "b", outcome: 0 })));
    lines.push(describe(thompsonSampling({ name: "bandit", op: "sample", seed: 42 })));
    lines.push(describe(thompsonSampling({ name: "bandit", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(thompsonSampling({ name: "bandit", op: "add-arm", arm: "a" })));
    lines.push(attempt("bad-op", () => thompsonSampling({ name: "bandit", op: "peek" } as unknown as ThompsonSamplingSpec)));
    lines.push(attempt("duplicate-arm", () => thompsonSampling({ name: "bandit", op: "add-arm", arm: "a" })));
    lines.push(attempt("unknown-arm", () => thompsonSampling({ name: "bandit", op: "record", arm: "z", outcome: 1 })));
    lines.push(attempt("sample-before-arms", () => thompsonSampling({ name: "fresh", op: "sample", seed: 42 })));
    lines.push(attempt("bad-outcome", () => thompsonSampling({ name: "bandit", op: "record", arm: "a", outcome: 2 })));
    lines.push(attempt("bad-seed", () => thompsonSampling({ name: "bandit", op: "sample", seed: -1 })));
    lines.push(attempt("seed-on-record", () => thompsonSampling({ name: "bandit", op: "record", arm: "a", outcome: 1, seed: 1 })));
    lines.push(attempt("secret-name", () => thompsonSampling({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => thompsonSampling({ name: "bandit", op: "status", password: "x" } as unknown as ThompsonSamplingSpec)));
    lines.push(attempt("unknown-field", () => thompsonSampling({ name: "bandit", op: "status", retries: 3 } as unknown as ThompsonSamplingSpec)));
    lines.push(`clean ${describe(thompsonSampling({ name: "bandit", op: "sample", seed: 42 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(thompsonSampling({ name: "bandit", op: "add-arm", arm: "a" })));
    lines.push(attempt("direct-garbage", () =>
      trap<ThompsonSamplingSpec, ThompsonSamplingResult>("thompsonSampling", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ThompsonSamplingSpec, ThompsonSamplingResult>("thompsonSampling", { name: "bandit", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<ThompsonSamplingSpec, ThompsonSamplingResult>("thompsonSampling", { name: "bandit", op: "sample", seed: "many" })));
    lines.push(`clean ${describe(thompsonSampling({ name: "bandit", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(thompsonSampling({ name: "bandit", op: "add-arm", arm: "a" })));
    lines.push(describe(thompsonSampling({ name: "bandit", op: "add-arm", arm: "b" })));
    lines.push(describe(thompsonSampling({ name: "bandit", op: "record", arm: "a", outcome: 1 })));
    lines.push(describe(thompsonSampling({ name: "bandit", op: "record", arm: "a", outcome: 1 })));
    lines.push(describe(thompsonSampling({ name: "bandit", op: "record", arm: "b", outcome: 0 })));
    const g = gate({ question: "finish thompson-sampling?" });
    const status = thompsonSampling({ name: "bandit", op: "sample", seed: 42 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
