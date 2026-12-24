// Leader-election trap test workflow (PM
// 2026-12-23i slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  leaderElection,
  type LeaderElectionResult,
  type LeaderElectionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LeaderElectionInput { mode: string; label: string }
export interface LeaderElectionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LeaderElectionResult): string {
  return `${r.name}:${r.op}:${r.status}:leader=${r.leader}` +
    `:term=${r.term}:votes=${r.votes}:quorum=${r.quorum}` +
    `:heartbeats=${r.heartbeats}`;
}

export default function run(
  input: LeaderElectionInput,
): LeaderElectionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const first = leaderElection({ name: "cluster", op: "campaign",
      candidate: "ada", term: 1, votes: 2, quorum: 2 });
    lines.push(describe(first));
    lines.push(describe(leaderElection({ name: "cluster",
      op: "heartbeat", candidate: "ada", term: 1 })));
    lines.push(describe(leaderElection({ name: "cluster", op: "campaign",
      candidate: "bob", term: 2, votes: 1, quorum: 2 })));
    lines.push(describe(leaderElection({ name: "cluster", op: "status" })));
    return { value: `${input.mode}:${describe(first)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(leaderElection({ name: "cluster", op: "campaign",
      candidate: "ada", term: 2, votes: 2, quorum: 2 })));
    lines.push(attempt("bad-op", () => leaderElection(
      { name: "cluster", op: "peek" } as unknown as LeaderElectionSpec)));
    lines.push(attempt("stale-term", () => leaderElection(
      { name: "cluster", op: "campaign", candidate: "bob", term: 1,
        votes: 3, quorum: 2 })));
    lines.push(attempt("split-brain", () => leaderElection(
      { name: "cluster", op: "campaign", candidate: "bob", term: 2,
        votes: 3, quorum: 2 })));
    lines.push(attempt("non-leader-heartbeat", () => leaderElection(
      { name: "cluster", op: "heartbeat", candidate: "bob", term: 2 })));
    lines.push(attempt("bad-votes", () => leaderElection(
      { name: "cluster", op: "campaign", candidate: "bob", term: 3,
        votes: -1, quorum: 2 })));
    lines.push(attempt("bad-quorum", () => leaderElection(
      { name: "cluster", op: "campaign", candidate: "bob", term: 3,
        votes: 2, quorum: 0 })));
    lines.push(attempt("secret-candidate", () => leaderElection(
      { name: "cluster", op: "heartbeat", candidate: "apiKey", term: 2 })));
    lines.push(attempt("secret-name", () => leaderElection(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => leaderElection(
      { name: "cluster", op: "status",
        password: "x" } as unknown as LeaderElectionSpec)));
    lines.push(attempt("unknown-field", () => leaderElection(
      { name: "cluster", op: "status",
        retries: 3 } as unknown as LeaderElectionSpec)));
    lines.push(attempt("candidate-on-status", () => leaderElection(
      { name: "cluster", op: "status", candidate: "ada" })));
    lines.push(`clean ${describe(leaderElection(
      { name: "cluster", op: "heartbeat", candidate: "ada", term: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(leaderElection({ name: "cluster", op: "campaign",
      candidate: "ada", term: 2, votes: 2, quorum: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<LeaderElectionSpec, LeaderElectionResult>("leaderElection", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LeaderElectionSpec, LeaderElectionResult>("leaderElection", {
        name: "cluster", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-stale", () =>
      trap<LeaderElectionSpec, LeaderElectionResult>("leaderElection", {
        name: "cluster", op: "campaign", candidate: "bob", term: 1,
        votes: 3, quorum: 2,
      })));
    lines.push(`clean ${describe(leaderElection(
      { name: "cluster", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(leaderElection({ name: "cluster", op: "campaign",
      candidate: "ada", term: 1, votes: 2, quorum: 2 })));
    const g = gate({ question: "finish leader-election?" });
    lines.push(describe(leaderElection({ name: "cluster", op: "campaign",
      candidate: "bob", term: 2, votes: 2, quorum: 2 })));
    lines.push(describe(leaderElection({ name: "cluster",
      op: "heartbeat", candidate: "bob", term: 2 })));
    const status = leaderElection({ name: "cluster", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
