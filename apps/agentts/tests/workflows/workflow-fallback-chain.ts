// Fallback-chain trap test workflow (PM 2026-12-23e slice 2).
// Modes: basic/mock (primary fails, secondary wins, tertiary
// never attempted, settled refusal, independent chain wins
// first try), exhaustion (every candidate fails, exhaustion
// named, settled refusal), hostile (battery of refused specs
// caught by name around one clean chain), direct-hostile
// (direct trap() garbage caught), kill (two fallbacks fail,
// slow exec — SIGKILL cross-shift: third candidate wins,
// each attempt exactly once).
import {
  exec,
  fallbackChain,
  type FallbackChainResult,
  type FallbackChainSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FallbackInput {
  mode: string;
  label: string;
}
export interface FallbackOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { reason?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.reason ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: FallbackChainResult): string {
  return `${r.name}:${r.candidate}#${r.index}:attempts=${r.attempts}` +
    `:won=${r.won}:exhausted=${r.exhausted}:next=${r.next ?? "-"}:${r.reason}`;
}

export default function run(input: FallbackInput): FallbackOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const chain = ["primary", "secondary", "tertiary"];
    lines.push(describe(fallbackChain(
      { name: "api", chain, candidate: "primary", outcome: "failed", error: "primary down" })));
    const won = fallbackChain(
      { name: "api", chain, candidate: "secondary", outcome: "succeeded" });
    lines.push(describe(won));
    // First success wins: tertiary is never attempted, and a
    // late call on the settled chain refuses named.
    lines.push(attempt("after-win", () => fallbackChain(
      { name: "api", chain, candidate: "tertiary", outcome: "failed", error: "late" })));
    // An independent chain is unaffected and can win first try.
    lines.push(describe(fallbackChain(
      { name: "db", chain: ["only"], candidate: "only", outcome: "succeeded" })));
    return { value: `${input.mode}:${describe(won)}`, lines };
  }
  if (input.mode === "exhaustion") {
    const chain = ["alpha", "beta"];
    lines.push(describe(fallbackChain(
      { name: "all-down", chain, candidate: "alpha", outcome: "failed", error: "alpha down" })));
    const exhausted = fallbackChain(
      { name: "all-down", chain, candidate: "beta", outcome: "failed", error: "beta down" });
    lines.push(describe(exhausted));
    lines.push(attempt("after-exhausted", () => fallbackChain(
      { name: "all-down", chain, candidate: "alpha", outcome: "succeeded" })));
    return { value: `exhaustion:${describe(exhausted)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("empty-chain", () => fallbackChain(
      { name: "h1", chain: [], candidate: "x", outcome: "failed" })));
    lines.push(attempt("dup-chain", () => fallbackChain(
      { name: "h2", chain: ["x", "x"], candidate: "x", outcome: "failed" })));
    lines.push(attempt("bad-candidate", () => fallbackChain(
      { name: "h3", chain: ["9bad"], candidate: "9bad", outcome: "failed" })));
    lines.push(attempt("secret-candidate", () => fallbackChain(
      { name: "h4", chain: ["apiKey"], candidate: "apiKey", outcome: "failed" })));
    lines.push(attempt("outside-chain", () => fallbackChain(
      { name: "h5", chain: ["a", "b"], candidate: "zzz", outcome: "failed" })));
    lines.push(attempt("bad-outcome", () => fallbackChain({
      name: "h6", chain: ["a"], candidate: "a", outcome: "meh",
    } as unknown as FallbackChainSpec)));
    lines.push(attempt("error-mismatch", () => fallbackChain(
      { name: "h7", chain: ["a"], candidate: "a", outcome: "succeeded", error: "nope" })));
    lines.push(attempt("secret-name", () => fallbackChain(
      { name: "apiKey", chain: ["a"], candidate: "a", outcome: "failed" })));
    lines.push(attempt("secret-field", () => fallbackChain({
      name: "h8", chain: ["a"], candidate: "a", outcome: "failed", password: "y",
    } as unknown as FallbackChainSpec)));
    lines.push(attempt("unknown-field", () => fallbackChain({
      name: "h9", chain: ["a"], candidate: "a", outcome: "failed", retries: 3,
    } as unknown as FallbackChainSpec)));
    const chain = ["first", "second", "third"];
    const a = fallbackChain(
      { name: "hostile", chain, candidate: "first", outcome: "failed", error: "boom" });
    lines.push(attempt("skip", () => fallbackChain(
      { name: "hostile", chain, candidate: "third", outcome: "failed" })));
    lines.push(attempt("repeat", () => fallbackChain(
      { name: "hostile", chain, candidate: "first", outcome: "failed" })));
    lines.push(attempt("chain-drift", () => fallbackChain(
      { name: "hostile", chain: ["first", "second", "other"], candidate: "second", outcome: "failed" })));
    const b = fallbackChain(
      { name: "hostile", chain, candidate: "second", outcome: "succeeded" });
    lines.push(`clean ${describe(a)}|${describe(b)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<FallbackChainSpec, FallbackChainResult>("fallbackChain", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FallbackChainSpec, FallbackChainResult>("fallbackChain", {
        name: "d1", chain: ["a"], candidate: "a", outcome: "failed", apiToken: "y",
      })));
    lines.push(attempt("direct-dup", () =>
      trap<FallbackChainSpec, FallbackChainResult>("fallbackChain", {
        name: "d2", chain: ["a", "a"], candidate: "a", outcome: "failed",
      })));
    const clean = fallbackChain(
      { name: "direct", chain: ["only"], candidate: "only", outcome: "succeeded" });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const chain = ["primary", "secondary", "tertiary"];
    const a = fallbackChain(
      { name: "kill", chain, candidate: "primary", outcome: "failed", error: "primary down" });
    const b = fallbackChain(
      { name: "kill", chain, candidate: "secondary", outcome: "failed", error: "secondary down" });
    lines.push(describe(a), describe(b));
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 8; printf slow-done"] });
    const won = fallbackChain(
      { name: "kill", chain, candidate: "tertiary", outcome: "succeeded" });
    return {
      value: `kill:${slow.stdout}:${describe(a)}|${describe(b)}|${describe(won)}`,
      lines,
    };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
