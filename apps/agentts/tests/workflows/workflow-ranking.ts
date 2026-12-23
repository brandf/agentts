// Ranking trap test workflow (PM 2026-12-23g
// slice 4). Modes: basic/mock (desc order exact,
// stable tie-break with competition ranks, limit,
// asc), hostile (empty/duplicate/oversized items,
// bad/oversized scores, bad limit/order, secret
// name/item/field, unknown field refusals caught
// by name around a clean ranking), direct-hostile,
// kill (rank, park at a gate — driver SIGKILLed,
// gate answered while dead, restart replays
// exactly once, ranks on).
import {
  gate,
  ranking,
  type RankingResult,
  type RankingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RankingInput { mode: string; label: string }
export interface RankingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { ranked?: unknown[] };
    return `${label} UNEXPECTED-OK ranked=${r?.ranked?.length}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RankingResult): string {
  return `${r.name}:${r.order}:limit=${r.limit}:count=${r.count}:` +
    r.ranked.map((x) => `${x.rank}:${x.name}=${x.score}`).join(",") +
    `:tie=${r.tieBreak}:hash=${r.rankingHash.slice(0, 12)}`;
}
const ITEMS = [
  { name: "bravo", score: 90 }, { name: "alpha", score: 90 },
  { name: "charlie", score: 70 }, { name: "delta", score: 100 },
];

export default function run(input: RankingInput): RankingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const main = ranking({ name: "board", items: ITEMS });
    lines.push(describe(main));
    lines.push(describe(ranking({ name: "board", items: ITEMS, limit: 2 })));
    lines.push(describe(ranking({ name: "board", items: ITEMS, order: "asc" })));
    lines.push(describe(ranking({ name: "board", items: [
      { name: "echo", score: -1 }, { name: "foxtrot", score: 0 },
    ] })));
    return { value: `${input.mode}:${describe(main)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ranking({ name: "board", items: ITEMS })));
    lines.push(attempt("empty-items", () => ranking(
      { name: "board", items: [] })));
    lines.push(attempt("duplicate-item", () => ranking(
      { name: "board", items: [
        { name: "alpha", score: 1 }, { name: "alpha", score: 2 }] })));
    lines.push(attempt("oversized-items", () => ranking(
      { name: "board", items: Array.from({ length: 257 }, (_, i) => (
        { name: `item-${i}`, score: i })) })));
    lines.push(attempt("bad-score", () => ranking(
      { name: "board", items: [
        { name: "alpha", score: "high" }] } as unknown as RankingSpec)));
    lines.push(attempt("oversized-score", () => ranking(
      { name: "board", items: [{ name: "alpha", score: 2e15 }] })));
    lines.push(attempt("limit-zero", () => ranking(
      { name: "board", items: ITEMS, limit: 0 })));
    lines.push(attempt("limit-over", () => ranking(
      { name: "board", items: ITEMS, limit: 5 })));
    lines.push(attempt("bad-order", () => ranking(
      { name: "board", items: ITEMS, order: "random" } as unknown as RankingSpec)));
    lines.push(attempt("secret-item", () => ranking(
      { name: "board", items: [{ name: "apiKey", score: 1 }] })));
    lines.push(attempt("secret-name", () => ranking(
      { name: "apiKey", items: ITEMS })));
    lines.push(attempt("secret-field", () => ranking(
      { name: "board", items: ITEMS, password: "y" } as unknown as RankingSpec)));
    lines.push(attempt("unknown-field", () => ranking(
      { name: "board", items: ITEMS, retries: 3 } as unknown as RankingSpec)));
    lines.push(`clean ${describe(ranking({ name: "board", items: ITEMS, limit: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ranking({ name: "board", items: ITEMS })));
    lines.push(attempt("direct-garbage", () =>
      trap<RankingSpec, RankingResult>("ranking", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RankingSpec, RankingResult>("ranking", {
        name: "board", items: ITEMS, apiToken: "y",
      })));
    lines.push(attempt("direct-nan", () =>
      trap<RankingSpec, RankingResult>("ranking", {
        name: "board", items: [{ name: "alpha", score: Number.NaN }],
      })));
    lines.push(`clean ${describe(ranking({ name: "board", items: ITEMS, limit: 1 }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ranking({ name: "board", items: ITEMS })));
    const g = gate({ question: "finish ranking?" });
    const next = ranking({ name: "board", items: [
      { name: "echo", score: 5 }, { name: "foxtrot", score: 9 }] });
    lines.push(describe(next));
    return { value: `kill:${g.answer}:${describe(next)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
