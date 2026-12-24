// Auction trap test workflow (PM
// 2026-12-23j slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  auction,
  type AuctionResult,
  type AuctionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AuctionInput { mode: string; label: string }
export interface AuctionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function fmt(v: number | null): string {
  return v === null ? "null" : v.toFixed(2);
}
function describe(r: AuctionResult): string {
  return `${r.name}:${r.op}:${r.status}:item=${r.item}:reserve=${r.reserve}:highBid=${r.highBid}:highBidder=${r.highBidder}:bids=${r.bids}:winner=${r.winner}`;
}

export default function run(
  input: AuctionInput,
): AuctionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(auction({ name: "lot", op: "open", item: "vase", reserve: 50 })));
    lines.push(describe(auction({ name: "lot", op: "bid", bidder: "ann", amount: 60 })));
    lines.push(describe(auction({ name: "lot", op: "bid", bidder: "ben", amount: 75 })));
    lines.push(describe(auction({ name: "lot", op: "close" })));
    lines.push(describe(auction({ name: "lot", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(auction({ name: "lot", op: "open", item: "vase", reserve: 50 })));
    lines.push(describe(auction({ name: "lot", op: "bid", bidder: "ann", amount: 60 })));
    lines.push(attempt("bad-op", () => auction(
      { name: "lot", op: "peek" } as unknown as AuctionSpec)));
    lines.push(attempt("bid-low", () => auction({ name: "lot", op: "bid", bidder: "ben", amount: 60 })));
    lines.push(attempt("bid-missing-bidder", () => auction({ name: "lot", op: "bid", amount: 70 })));
    lines.push(attempt("open-again", () => auction({ name: "lot", op: "open", item: "lamp" })));
    lines.push(attempt("close-before-open", () => auction({ name: "ghost", op: "close" })));
    lines.push(attempt("amount-on-close", () => auction({ name: "lot", op: "close", amount: 75 })));
    lines.push(attempt("secret-name", () => auction({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => auction(
      { name: "lot", op: "status", password: "x" } as unknown as AuctionSpec)));
    lines.push(attempt("unknown-field", () => auction(
      { name: "lot", op: "status", retries: 3 } as unknown as AuctionSpec)));
    lines.push(`clean ${describe(auction({ name: "lot", op: "bid", bidder: "ben", amount: 75 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(auction({ name: "lot", op: "open", item: "vase", reserve: 50 })));
    lines.push(attempt("direct-garbage", () =>
      trap<AuctionSpec, AuctionResult>("auction", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AuctionSpec, AuctionResult>("auction", { name: "lot", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bid-before-open", () =>
      trap<AuctionSpec, AuctionResult>("auction", { name: "ghost", op: "bid", bidder: "ann", amount: 10 })));
    lines.push(`clean ${describe(auction({ name: "lot", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(auction({ name: "lot", op: "open", item: "vase", reserve: 50 })));
    const g = gate({ question: "finish auction?" });
    lines.push(describe(auction({ name: "lot", op: "bid", bidder: "ann", amount: 60 })));
    const status = auction({ name: "lot", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
