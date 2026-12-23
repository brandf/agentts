// Sampling trap test workflow (PM 2026-12-23f slice
// 4). Modes: basic/mock (seed-1 draw 3 pinned
// exact, same seed+items under another name same
// sample, full draw is a permutation, count 0
// empty, seed-2 differs), hostile (duplicate/empty/
// oversized items, count out of range, bad seed,
// secret, unknown-field refusals caught by name
// around a clean draw), direct-hostile, kill (draw,
// park at a gate — driver SIGKILLed, gate answered
// while dead, restart replays the sample exactly
// once, draws on with the same seed).
import {
  gate,
  sampling,
  type SamplingResult,
  type SamplingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SamplingInput { mode: string; label: string }
export interface SamplingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { sample?: string[] };
    return `${label} UNEXPECTED-OK sample=[${r?.sample}]`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SamplingResult): string {
  return `${r.name}:seed=${r.seed}:count=${r.count}` +
    `:sample=[${r.sample.join(",")}]:algo=${r.algorithm}` +
    `:hash=${r.sampleHash.slice(0, 12)}`;
}
const ITEMS = ["alpha", "bravo", "charlie", "delta",
  "echo", "foxtrot", "golf", "hotel"];

export default function run(input: SamplingInput): SamplingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const first = sampling({
      name: "draw", seed: "seed-1", items: ITEMS, count: 3,
    });
    lines.push(describe(first));
    lines.push(describe(sampling({
      name: "other-name", seed: "seed-1", items: ITEMS, count: 3,
    })));
    lines.push(describe(sampling({
      name: "draw", seed: "seed-1", items: ITEMS, count: 8,
    })));
    lines.push(describe(sampling({
      name: "draw", seed: "seed-1", items: ITEMS, count: 0,
    })));
    lines.push(describe(sampling({
      name: "draw", seed: "seed-2", items: ITEMS, count: 3,
    })));
    return { value: `${input.mode}:${describe(first)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sampling({
      name: "draw", seed: "seed-1", items: ITEMS, count: 3,
    })));
    lines.push(attempt("duplicate-items", () => sampling(
      { name: "draw", seed: "s", items: ["alpha", "alpha"], count: 1 })));
    lines.push(attempt("empty-items", () => sampling(
      { name: "draw", seed: "s", items: [], count: 0 })));
    lines.push(attempt("oversized-items", () => sampling({
      name: "draw", seed: "s", count: 1,
      items: Array.from({ length: 257 }, (_, i) => `i${i}`),
    })));
    lines.push(attempt("count-too-big", () => sampling(
      { name: "draw", seed: "s", items: ITEMS, count: 9 })));
    lines.push(attempt("count-negative", () => sampling(
      { name: "draw", seed: "s", items: ITEMS, count: -1 })));
    lines.push(attempt("bad-seed", () => sampling(
      { name: "draw", seed: "", items: ITEMS, count: 1 })));
    lines.push(attempt("bad-item", () => sampling(
      { name: "draw", seed: "s", items: ["../escape"], count: 1 })));
    lines.push(attempt("secret-item", () => sampling(
      { name: "draw", seed: "s", items: ["apiKey"], count: 1 })));
    lines.push(attempt("secret-name", () => sampling(
      { name: "apiKey", seed: "s", items: ITEMS, count: 1 })));
    lines.push(attempt("secret-field", () => sampling({
      name: "draw", seed: "s", items: ITEMS, count: 1, password: "y",
    } as unknown as SamplingSpec)));
    lines.push(attempt("unknown-field", () => sampling({
      name: "draw", seed: "s", items: ITEMS, count: 1, retries: 3,
    } as unknown as SamplingSpec)));
    const clean = sampling({
      name: "draw", seed: "seed-1", items: ITEMS, count: 3,
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sampling({
      name: "draw", seed: "seed-1", items: ITEMS, count: 3,
    })));
    lines.push(attempt("direct-garbage", () =>
      trap<SamplingSpec, SamplingResult>("sampling", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SamplingSpec, SamplingResult>("sampling", {
        name: "draw", seed: "s", items: ITEMS, count: 1, apiToken: "y",
      })));
    lines.push(attempt("direct-count", () =>
      trap<SamplingSpec, SamplingResult>("sampling", {
        name: "draw", seed: "s", items: ITEMS, count: 99,
      })));
    const clean = sampling({
      name: "draw", seed: "seed-1", items: ITEMS, count: 3,
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sampling({
      name: "draw", seed: "seed-1", items: ITEMS, count: 3,
    })));
    const g = gate({ question: "finish sampling?" });
    const again = sampling({
      name: "draw", seed: "seed-1", items: ITEMS, count: 3,
    });
    lines.push(describe(again));
    return { value: `kill:${g.answer}:${describe(again)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
