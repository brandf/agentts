// Reflection trap test workflow (PM 2026-12-23e slice 4).
// Modes: basic/mock (revise, revise, accept stops named,
// later round settled-refused, independent loop accepts),
// max-rounds (revise to the bound stops named max-rounds),
// hostile (battery of refused specs caught by name around
// clean rounds), direct-hostile (direct trap() garbage
// caught), kill (two rounds journaled, slow exec —
// SIGKILL cross-shift: third round accepts, bound exact,
// each round exactly once).
import {
  exec,
  reflection,
  type ReflectionResult,
  type ReflectionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReflectionInput {
  mode: string;
  label: string;
}
export interface ReflectionOut {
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

function describe(r: ReflectionResult): string {
  return `${r.name}:round=${r.round}/${r.maxRounds}:${r.verdict}` +
    `:score=${r.score}:used=${r.roundsUsed}:rem=${r.remaining}` +
    `:stopped=${r.stopped}:accepted=${r.accepted}` +
    `:exhausted=${r.exhausted}:${r.reason}:next=${r.nextRound}`;
}

export default function run(input: ReflectionInput): ReflectionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reflection(
      { name: "draft", maxRounds: 3, round: 1, verdict: "revise", critique: "opening is muddy", score: 40 })));
    lines.push(describe(reflection(
      { name: "draft", maxRounds: 3, round: 2, verdict: "revise", critique: "ending needs a beat", score: 70 })));
    const accepted = reflection(
      { name: "draft", maxRounds: 3, round: 3, verdict: "accept", critique: "clean now", score: 95 });
    lines.push(describe(accepted));
    // Accepted: no later round runs, a late call on the
    // stopped loop refuses named.
    lines.push(attempt("after-accept", () => reflection(
      { name: "draft", maxRounds: 3, round: 3, verdict: "revise", critique: "one more" })));
    // An independent loop is unaffected and can accept alone.
    lines.push(describe(reflection(
      { name: "solo", maxRounds: 1, round: 1, verdict: "accept", score: 100 })));
    return { value: `${input.mode}:${describe(accepted)}`, lines };
  }
  if (input.mode === "max-rounds") {
    lines.push(describe(reflection(
      { name: "stuck", maxRounds: 2, round: 1, verdict: "revise", critique: "still off", score: 30 })));
    const exhausted = reflection(
      { name: "stuck", maxRounds: 2, round: 2, verdict: "revise", critique: "still off again", score: 35 });
    lines.push(describe(exhausted));
    // Bound hit: no third round, settled refuses named.
    lines.push(attempt("after-max", () => reflection(
      { name: "stuck", maxRounds: 2, round: 3, verdict: "accept" })));
    return { value: `max-rounds:${describe(exhausted)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("max-zero", () => reflection(
      { name: "h1", maxRounds: 0, round: 1, verdict: "accept" })));
    lines.push(attempt("max-over", () => reflection(
      { name: "h2", maxRounds: 17, round: 1, verdict: "accept" })));
    lines.push(attempt("max-fraction", () => reflection(
      { name: "h3", maxRounds: 2.5, round: 1, verdict: "accept" })));
    lines.push(attempt("round-zero", () => reflection(
      { name: "h4", maxRounds: 3, round: 0, verdict: "accept" })));
    lines.push(attempt("round-skip", () => reflection(
      { name: "h5", maxRounds: 3, round: 2, verdict: "revise", critique: "skip" })));
    lines.push(attempt("round-over-bound", () => reflection(
      { name: "h6", maxRounds: 2, round: 3, verdict: "accept" })));
    lines.push(attempt("bad-verdict", () => reflection({
      name: "h7", maxRounds: 3, round: 1, verdict: "meh",
    } as unknown as ReflectionSpec)));
    lines.push(attempt("revise-no-critique", () => reflection(
      { name: "h8", maxRounds: 3, round: 1, verdict: "revise" })));
    lines.push(attempt("oversized-critique", () => reflection(
      { name: "h9", maxRounds: 3, round: 1, verdict: "revise", critique: "x".repeat(1025) })));
    lines.push(attempt("score-over", () => reflection(
      { name: "h10", maxRounds: 3, round: 1, verdict: "accept", score: 101 })));
    lines.push(attempt("score-fraction", () => reflection(
      { name: "h11", maxRounds: 3, round: 1, verdict: "accept", score: 50.5 })));
    lines.push(attempt("secret-name", () => reflection(
      { name: "apiKey", maxRounds: 3, round: 1, verdict: "accept" })));
    lines.push(attempt("secret-field", () => reflection({
      name: "h12", maxRounds: 3, round: 1, verdict: "accept", password: "y",
    } as unknown as ReflectionSpec)));
    lines.push(attempt("unknown-field", () => reflection({
      name: "h13", maxRounds: 3, round: 1, verdict: "accept", retries: 3,
    } as unknown as ReflectionSpec)));
    const a = reflection(
      { name: "hostile", maxRounds: 3, round: 1, verdict: "revise", critique: "fix it", score: 50 });
    lines.push(attempt("repeat", () => reflection(
      { name: "hostile", maxRounds: 3, round: 1, verdict: "revise", critique: "again" })));
    lines.push(attempt("max-drift", () => reflection(
      { name: "hostile", maxRounds: 5, round: 2, verdict: "accept" })));
    lines.push(attempt("skip", () => reflection(
      { name: "hostile", maxRounds: 3, round: 3, verdict: "accept" })));
    const b = reflection(
      { name: "hostile", maxRounds: 3, round: 2, verdict: "accept", score: 90 });
    lines.push(`clean ${describe(a)}|${describe(b)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<ReflectionSpec, ReflectionResult>("reflection", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReflectionSpec, ReflectionResult>("reflection", {
        name: "d1", maxRounds: 3, round: 1, verdict: "accept", apiToken: "y",
      })));
    lines.push(attempt("direct-bad-max", () =>
      trap<ReflectionSpec, ReflectionResult>("reflection", {
        name: "d2", maxRounds: 99, round: 1, verdict: "accept",
      })));
    const clean = reflection(
      { name: "direct", maxRounds: 1, round: 1, verdict: "accept" });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const a = reflection(
      { name: "kill", maxRounds: 3, round: 1, verdict: "revise", critique: "first pass weak", score: 40 });
    const b = reflection(
      { name: "kill", maxRounds: 3, round: 2, verdict: "revise", critique: "second pass closer", score: 65 });
    lines.push(describe(a), describe(b));
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 8; printf slow-done"] });
    const accepted = reflection(
      { name: "kill", maxRounds: 3, round: 3, verdict: "accept", score: 92 });
    return {
      value: `kill:${slow.stdout}:${describe(a)}|${describe(b)}|${describe(accepted)}`,
      lines,
    };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
