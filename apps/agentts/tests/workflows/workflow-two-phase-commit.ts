// Two-phase-commit trap test workflow (PM
// 2026-12-23k slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  twoPhaseCommit,
  type TwoPhaseCommitResult,
  type TwoPhaseCommitSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TwoPhaseCommitInput { mode: string; label: string }
export interface TwoPhaseCommitOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TwoPhaseCommitResult): string {
  return `${r.name}:${r.op}:${r.status}:participant=${r.participant ?? "-"}:vote=${r.vote ?? "-"}:participants=${r.participants}:yes=${r.yesVotes}:no=${r.noVotes}:decision=${r.decision ?? "-"}`;
}

export default function run(
  input: TwoPhaseCommitInput,
): TwoPhaseCommitOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(twoPhaseCommit({ name: "txn", op: "prepare", participant: "ada", vote: "yes" })));
    lines.push(describe(twoPhaseCommit({ name: "txn", op: "prepare", participant: "bob", vote: "yes" })));
    lines.push(describe(twoPhaseCommit({ name: "txn", op: "status" })));
    lines.push(describe(twoPhaseCommit({ name: "txn", op: "commit" })));
    lines.push(describe(twoPhaseCommit({ name: "txn", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(twoPhaseCommit({ name: "txn", op: "prepare", participant: "ada", vote: "yes" })));
    lines.push(attempt("bad-op", () => twoPhaseCommit(
      { name: "txn", op: "peek" } as unknown as TwoPhaseCommitSpec)));
    lines.push(attempt("vote-garbage", () => twoPhaseCommit(
      { name: "txn", op: "prepare", participant: "bob", vote: "maybe" } as unknown as TwoPhaseCommitSpec)));
    lines.push(attempt("repeat-participant", () => twoPhaseCommit({ name: "txn", op: "prepare", participant: "ada", vote: "yes" })));
    lines.push(attempt("participant-on-commit", () => twoPhaseCommit({ name: "txn", op: "commit", participant: "ada" })));
    lines.push(attempt("secret-name", () => twoPhaseCommit({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => twoPhaseCommit(
      { name: "txn", op: "status", password: "x" } as unknown as TwoPhaseCommitSpec)));
    lines.push(attempt("unknown-field", () => twoPhaseCommit(
      { name: "txn", op: "status", retries: 3 } as unknown as TwoPhaseCommitSpec)));
    lines.push(describe(twoPhaseCommit({ name: "txn", op: "prepare", participant: "bob", vote: "no" })));
    lines.push(attempt("mixed-commit", () => twoPhaseCommit({ name: "txn", op: "commit" })));
    lines.push(`clean ${describe(twoPhaseCommit({ name: "txn", op: "abort" }))}`);
    lines.push(attempt("commit-after-abort", () => twoPhaseCommit({ name: "txn", op: "commit" })));
    lines.push(attempt("prepare-after-abort", () => twoPhaseCommit({ name: "txn", op: "prepare", participant: "cy", vote: "yes" })));
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(twoPhaseCommit({ name: "txn", op: "prepare", participant: "ada", vote: "yes" })));
    lines.push(attempt("direct-garbage", () =>
      trap<TwoPhaseCommitSpec, TwoPhaseCommitResult>("twoPhaseCommit", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TwoPhaseCommitSpec, TwoPhaseCommitResult>("twoPhaseCommit", { name: "txn", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-vote-garbage", () =>
      trap<TwoPhaseCommitSpec, TwoPhaseCommitResult>("twoPhaseCommit", { name: "txn", op: "prepare", participant: "bob", vote: 1 })));
    lines.push(`clean ${describe(twoPhaseCommit({ name: "txn", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(twoPhaseCommit({ name: "txn", op: "prepare", participant: "ada", vote: "yes" })));
    const g = gate({ question: "finish two-phase-commit?" });
    lines.push(describe(twoPhaseCommit({ name: "txn", op: "prepare", participant: "bob", vote: "yes" })));
    const committed = twoPhaseCommit({ name: "txn", op: "commit" });
    lines.push(describe(committed));
    return { value: `kill:${g.answer}:${describe(committed)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
