// Aggregation trap test workflow (PM 2026-12-23g
// slice 3). Modes: basic/mock (sum/count/min/max/
// avg exact, ties keep first, single item,
// negatives), hostile (empty/duplicate/oversized
// items, non-numeric/oversized values, secret
// name/item/field, unknown field refusals caught
// by name around a clean aggregation),
// direct-hostile, kill (aggregate, park at a gate
// — driver SIGKILLed, gate answered while dead,
// restart replays exactly once, aggregates on).
import {
  aggregation,
  gate,
  type AggregationResult,
  type AggregationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AggregationInput { mode: string; label: string }
export interface AggregationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { sum?: number };
    return `${label} UNEXPECTED-OK sum=${r?.sum}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AggregationResult): string {
  return `${r.name}:count=${r.count}:sum=${r.sum}:min=${r.min}` +
    `:max=${r.max}:avg=${r.avg}:minItem=${r.minItem}:maxItem=${r.maxItem}` +
    `:hash=${r.itemsHash.slice(0, 12)}`;
}

export default function run(input: AggregationInput): AggregationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const main = aggregation({ name: "scores", items: [
      { name: "alpha", value: 10 }, { name: "bravo", value: 20 },
      { name: "charlie", value: 30 }, { name: "delta", value: -5 },
    ] });
    lines.push(describe(main));
    lines.push(describe(aggregation({ name: "scores", items: [
      { name: "echo", value: 7 }, { name: "foxtrot", value: 7 },
      { name: "golf", value: 1 }, { name: "hotel", value: 1 },
    ] })));
    lines.push(describe(aggregation({ name: "single", items: [
      { name: "india", value: 42 },
    ] })));
    lines.push(describe(aggregation({ name: "scores", items: [
      { name: "juliett", value: 2.5 }, { name: "kilo", value: 2.5 },
    ] })));
    return { value: `${input.mode}:${describe(main)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(aggregation({ name: "scores", items: [
      { name: "alpha", value: 10 },
    ] })));
    lines.push(attempt("empty-items", () => aggregation(
      { name: "scores", items: [] })));
    lines.push(attempt("duplicate-item", () => aggregation(
      { name: "scores", items: [
        { name: "alpha", value: 1 }, { name: "alpha", value: 2 }] })));
    lines.push(attempt("oversized-items", () => aggregation(
      { name: "scores", items: Array.from({ length: 257 }, (_, i) => (
        { name: `item-${i}`, value: i })) })));
    lines.push(attempt("non-numeric", () => aggregation(
      { name: "scores", items: [
        { name: "alpha", value: "ten" }] } as unknown as AggregationSpec)));
    lines.push(attempt("oversized-value", () => aggregation(
      { name: "scores", items: [{ name: "alpha", value: 2e15 }] })));
    lines.push(attempt("bad-item-name", () => aggregation(
      { name: "scores", items: [{ name: "../x", value: 1 }] })));
    lines.push(attempt("secret-item", () => aggregation(
      { name: "scores", items: [{ name: "apiKey", value: 1 }] })));
    lines.push(attempt("secret-name", () => aggregation(
      { name: "apiKey", items: [{ name: "alpha", value: 1 }] })));
    lines.push(attempt("secret-field", () => aggregation(
      { name: "scores", items: [{ name: "alpha", value: 1 }],
        password: "y" } as unknown as AggregationSpec)));
    lines.push(attempt("unknown-field", () => aggregation(
      { name: "scores", items: [{ name: "alpha", value: 1 }],
        retries: 3 } as unknown as AggregationSpec)));
    lines.push(`clean ${describe(aggregation({ name: "scores", items: [
      { name: "alpha", value: 10 }, { name: "bravo", value: 30 }] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(aggregation({ name: "scores", items: [
      { name: "alpha", value: 10 }] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AggregationSpec, AggregationResult>("aggregation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AggregationSpec, AggregationResult>("aggregation", {
        name: "scores", items: [{ name: "alpha", value: 1 }], apiToken: "y",
      })));
    lines.push(attempt("direct-nan", () =>
      trap<AggregationSpec, AggregationResult>("aggregation", {
        name: "scores", items: [{ name: "alpha", value: Number.NaN }],
      })));
    lines.push(`clean ${describe(aggregation({ name: "scores", items: [
      { name: "alpha", value: 10 }, { name: "bravo", value: 30 }] }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(aggregation({ name: "scores", items: [
      { name: "alpha", value: 10 }, { name: "bravo", value: 20 }] })));
    const g = gate({ question: "finish aggregation?" });
    const next = aggregation({ name: "scores", items: [
      { name: "charlie", value: 5 }] });
    lines.push(describe(next));
    return { value: `kill:${g.answer}:${describe(next)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
