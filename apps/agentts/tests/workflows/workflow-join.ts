// Join trap test workflow (PM 2026-12-23g slice 5).
// Modes: basic/mock (left/right arrivals, pairs on
// key match, unmatched named at close, status),
// hostile (bad side/key/item, duplicate arrival,
// already-joined, after-close, second close,
// secret name/key/item/field, unknown field
// refusals caught by name around clean arrivals),
// direct-hostile, kill (arrive, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, joins on).
import {
  gate,
  joinPairs,
  type JoinPairsResult,
  type JoinPairsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface JoinInput { mode: string; label: string }
export interface JoinOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { matched?: boolean };
    return `${label} UNEXPECTED-OK matched=${r?.matched}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: JoinPairsResult): string {
  return `${r.name}:${r.side}:key=${r.key}:item=${r.item}:matched=${r.matched}` +
    `:partner=${r.partnerItem}:pair=${r.leftItem}+${r.rightItem}` +
    `:pendingL=[${r.pendingLeft.join(",")}]:pendingR=[${r.pendingRight.join(",")}]` +
    `:unmatchedL=[${r.unmatchedLeft.join(",")}]:unmatchedR=[${r.unmatchedRight.join(",")}]` +
    `:closed=${r.closed}:matches=${r.matchedCount}`;
}

export default function run(input: JoinInput): JoinOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(joinPairs({ name: "pairing", side: "left", key: "k1", item: "alpha" })));
    lines.push(describe(joinPairs({ name: "pairing", side: "right", key: "k2", item: "bravo" })));
    const pair = joinPairs({ name: "pairing", side: "right", key: "k1", item: "charlie" });
    lines.push(describe(pair));
    lines.push(describe(joinPairs({ name: "pairing", side: "left", key: "k2", item: "delta" })));
    lines.push(describe(joinPairs({ name: "pairing", side: "left", key: "k3", item: "echo" })));
    lines.push(describe(joinPairs({ name: "pairing", side: "right", key: "k4", item: "foxtrot" })));
    lines.push(describe(joinPairs({ name: "pairing", side: "status" })));
    lines.push(describe(joinPairs({ name: "pairing", side: "close" })));
    return { value: `${input.mode}:${describe(pair)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(joinPairs({ name: "pairing", side: "left", key: "k1", item: "alpha" })));
    lines.push(attempt("bad-side", () => joinPairs(
      { name: "pairing", side: "middle", key: "k1", item: "x" } as unknown as JoinPairsSpec)));
    lines.push(attempt("bad-key", () => joinPairs(
      { name: "pairing", side: "right", key: "../k", item: "x" })));
    lines.push(attempt("missing-item", () => joinPairs(
      { name: "pairing", side: "right", key: "k1" })));
    lines.push(attempt("duplicate-arrival", () => joinPairs(
      { name: "pairing", side: "left", key: "k1", item: "again" })));
    lines.push(describe(joinPairs({ name: "pairing", side: "right", key: "k1", item: "charlie" })));
    lines.push(attempt("already-joined", () => joinPairs(
      { name: "pairing", side: "left", key: "k1", item: "again" })));
    lines.push(describe(joinPairs({ name: "pairing", side: "close" })));
    lines.push(attempt("after-close", () => joinPairs(
      { name: "pairing", side: "left", key: "k9", item: "late" })));
    lines.push(attempt("second-close", () => joinPairs(
      { name: "pairing", side: "close" })));
    lines.push(attempt("secret-key", () => joinPairs(
      { name: "other", side: "left", key: "apiKey", item: "x" })));
    lines.push(attempt("secret-item", () => joinPairs(
      { name: "other", side: "left", key: "k1", item: "apiKey" })));
    lines.push(attempt("secret-name", () => joinPairs(
      { name: "apiKey", side: "left", key: "k1", item: "x" })));
    lines.push(attempt("secret-field", () => joinPairs(
      { name: "other", side: "left", key: "k1", item: "x",
        password: "y" } as unknown as JoinPairsSpec)));
    lines.push(attempt("unknown-field", () => joinPairs(
      { name: "other", side: "left", key: "k1", item: "x",
        retries: 3 } as unknown as JoinPairsSpec)));
    lines.push(`clean ${describe(joinPairs({ name: "other", side: "left", key: "k1", item: "alpha" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(joinPairs({ name: "pairing", side: "left", key: "k1", item: "alpha" })));
    lines.push(attempt("direct-garbage", () =>
      trap<JoinPairsSpec, JoinPairsResult>("joinPairs", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<JoinPairsSpec, JoinPairsResult>("joinPairs", {
        name: "pairing", side: "right", key: "k1", item: "x", apiToken: "y",
      })));
    lines.push(attempt("direct-duplicate", () =>
      trap<JoinPairsSpec, JoinPairsResult>("joinPairs", {
        name: "pairing", side: "left", key: "k1", item: "again",
      })));
    lines.push(`clean ${describe(joinPairs({ name: "pairing", side: "right", key: "k1", item: "charlie" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(joinPairs({ name: "pairing", side: "left", key: "k1", item: "alpha" })));
    const g = gate({ question: "finish join?" });
    const pair = joinPairs({ name: "pairing", side: "right", key: "k1", item: "charlie" });
    lines.push(describe(pair));
    const closed = joinPairs({ name: "pairing", side: "close" });
    lines.push(describe(closed));
    return { value: `kill:${g.answer}:${describe(pair)}:${describe(closed)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
