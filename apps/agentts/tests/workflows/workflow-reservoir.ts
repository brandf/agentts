// Reservoir trap test workflow (PM
// 2026-12-23k slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reservoir,
  type ReservoirResult,
  type ReservoirSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReservoirInput { mode: string; label: string }
export interface ReservoirOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReservoirResult): string {
  return `${r.name}:${r.op}:${r.status}:item=${r.item ?? "-"}:size=${r.size ?? "-"}:seed=${r.seed ?? "-"}:seen=${r.seen}:replacements=${r.replacements}:sample=${r.sample.join("+") || "-"}`;
}

export default function run(
  input: ReservoirInput,
): ReservoirOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const items = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"];
    for (let i = 0; i < items.length; i++) {
      lines.push(describe(reservoir(i === 0
        ? { name: "stream", op: "add", item: items[i], size: 3, seed: 42 }
        : { name: "stream", op: "add", item: items[i] })));
    }
    lines.push(describe(reservoir({ name: "stream", op: "sample" })));
    lines.push(describe(reservoir({ name: "stream", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reservoir({ name: "stream", op: "add", item: "alpha", size: 3, seed: 42 })));
    lines.push(attempt("bad-op", () => reservoir(
      { name: "stream", op: "peek" } as unknown as ReservoirSpec)));
    lines.push(attempt("missing-size", () => reservoir({ name: "other", op: "add", item: "alpha" })));
    lines.push(attempt("size-drift", () => reservoir({ name: "stream", op: "add", item: "beta", size: 4, seed: 42 })));
    lines.push(attempt("seed-drift", () => reservoir({ name: "stream", op: "add", item: "beta", size: 3, seed: 7 })));
    lines.push(attempt("size-zero", () => reservoir({ name: "stream", op: "add", item: "beta", size: 0, seed: 42 })));
    lines.push(attempt("seed-negative", () => reservoir({ name: "stream", op: "add", item: "beta", size: 3, seed: -1 })));
    lines.push(attempt("item-on-sample", () => reservoir({ name: "stream", op: "sample", item: "beta" })));
    lines.push(attempt("secret-name", () => reservoir({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reservoir(
      { name: "stream", op: "status", password: "x" } as unknown as ReservoirSpec)));
    lines.push(attempt("unknown-field", () => reservoir(
      { name: "stream", op: "status", retries: 3 } as unknown as ReservoirSpec)));
    lines.push(`clean ${describe(reservoir({ name: "stream", op: "add", item: "beta" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reservoir({ name: "stream", op: "add", item: "alpha", size: 3, seed: 42 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReservoirSpec, ReservoirResult>("reservoir", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReservoirSpec, ReservoirResult>("reservoir", { name: "stream", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-size-garbage", () =>
      trap<ReservoirSpec, ReservoirResult>("reservoir", { name: "stream", op: "add", item: "beta", size: "big", seed: 42 })));
    lines.push(`clean ${describe(reservoir({ name: "stream", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reservoir({ name: "stream", op: "add", item: "alpha", size: 3, seed: 42 })));
    const g = gate({ question: "finish reservoir?" });
    lines.push(describe(reservoir({ name: "stream", op: "add", item: "beta" })));
    const sampled = reservoir({ name: "stream", op: "sample" });
    lines.push(describe(sampled));
    return { value: `kill:${g.answer}:${describe(sampled)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
