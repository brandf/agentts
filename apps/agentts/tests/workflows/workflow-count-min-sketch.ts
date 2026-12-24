// Count-min-sketch trap test workflow (PM
// 2026-12-23k slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  countMinSketch,
  type CountMinSketchResult,
  type CountMinSketchSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CountMinSketchInput { mode: string; label: string }
export interface CountMinSketchOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CountMinSketchResult): string {
  return `${r.name}:${r.op}:${r.status}:item=${r.item ?? "-"}:count=${r.count ?? "-"}:estimate=${r.estimate ?? "-"}:exact=${r.exact ?? "-"}:over=${r.overestimate ?? "-"}:bound=${r.errorBound}:total=${r.total}:distinct=${r.distinct}`;
}

export default function run(
  input: CountMinSketchInput,
): CountMinSketchOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    for (const item of ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"]) {
      lines.push(describe(countMinSketch({ name: "freq", op: "add", item })));
    }
    lines.push(describe(countMinSketch({ name: "freq", op: "add", item: "alpha", count: 2 })));
    lines.push(describe(countMinSketch({ name: "freq", op: "estimate", item: "alpha" })));
    lines.push(describe(countMinSketch({ name: "freq", op: "estimate", item: "iota" })));
    lines.push(describe(countMinSketch({ name: "freq", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(countMinSketch({ name: "freq", op: "add", item: "alpha", count: 2 })));
    lines.push(attempt("bad-op", () => countMinSketch(
      { name: "freq", op: "peek" } as unknown as CountMinSketchSpec)));
    lines.push(attempt("empty-item", () => countMinSketch({ name: "freq", op: "add", item: "" })));
    lines.push(attempt("count-zero", () => countMinSketch({ name: "freq", op: "add", item: "beta", count: 0 })));
    lines.push(attempt("count-fraction", () => countMinSketch({ name: "freq", op: "add", item: "beta", count: 1.5 })));
    lines.push(attempt("count-on-estimate", () => countMinSketch({ name: "freq", op: "estimate", item: "alpha", count: 1 })));
    lines.push(attempt("item-on-status", () => countMinSketch({ name: "freq", op: "status", item: "alpha" })));
    lines.push(attempt("secret-name", () => countMinSketch({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => countMinSketch(
      { name: "freq", op: "status", password: "x" } as unknown as CountMinSketchSpec)));
    lines.push(attempt("unknown-field", () => countMinSketch(
      { name: "freq", op: "status", retries: 3 } as unknown as CountMinSketchSpec)));
    lines.push(`clean ${describe(countMinSketch({ name: "freq", op: "estimate", item: "alpha" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(countMinSketch({ name: "freq", op: "add", item: "alpha" })));
    lines.push(attempt("direct-garbage", () =>
      trap<CountMinSketchSpec, CountMinSketchResult>("countMinSketch", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CountMinSketchSpec, CountMinSketchResult>("countMinSketch", { name: "freq", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-count-garbage", () =>
      trap<CountMinSketchSpec, CountMinSketchResult>("countMinSketch", { name: "freq", op: "add", item: "beta", count: "many" })));
    lines.push(`clean ${describe(countMinSketch({ name: "freq", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(countMinSketch({ name: "freq", op: "add", item: "alpha" })));
    const g = gate({ question: "finish count-min-sketch?" });
    lines.push(describe(countMinSketch({ name: "freq", op: "add", item: "beta" })));
    const est = countMinSketch({ name: "freq", op: "estimate", item: "alpha" });
    lines.push(describe(est));
    return { value: `kill:${g.answer}:${describe(est)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
