// Consensus-vote trap test workflow (PM 2026-12-23e slice 3).
// Modes: basic/mock (quorum reached passes, later voter
// settled-refused, independent vote passes), tie (2-2 at
// quorum 3 parks named tie), no-quorum (quorum unreachable
// parks named no-quorum), hostile (battery of refused specs
// caught by name around one clean vote), direct-hostile
// (direct trap() garbage caught), kill (two votes cast,
// slow exec — SIGKILL cross-shift: third vote reaches
// quorum, each vote exactly once).
import {
  consensusVote,
  exec,
  type ConsensusVoteResult,
  type ConsensusVoteSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConsensusInput {
  mode: string;
  label: string;
}
export interface ConsensusOut {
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

function describe(r: ConsensusVoteResult): string {
  return `${r.name}:${r.voter}=${r.vote}:cast=${r.cast}` +
    `:a=${r.approvals}:r=${r.rejections}:rem=${r.remaining}` +
    `:decided=${r.decided}:passed=${r.passed}:parked=${r.parked}:${r.reason}`;
}

export default function run(input: ConsensusInput): ConsensusOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const voters = ["alice", "bob", "carol", "dave", "erin"];
    lines.push(describe(consensusVote(
      { name: "ship", voters, quorum: 3, voter: "alice", vote: "approve", reason: "looks good" })));
    lines.push(describe(consensusVote(
      { name: "ship", voters, quorum: 3, voter: "bob", vote: "reject", reason: "risky" })));
    lines.push(describe(consensusVote(
      { name: "ship", voters, quorum: 3, voter: "carol", vote: "approve" })));
    const passed = consensusVote(
      { name: "ship", voters, quorum: 3, voter: "dave", vote: "approve" });
    lines.push(describe(passed));
    // Quorum reached: erin never votes, a late call on the
    // settled vote refuses named.
    lines.push(attempt("after-pass", () => consensusVote(
      { name: "ship", voters, quorum: 3, voter: "erin", vote: "approve" })));
    // An independent vote is unaffected and can pass alone.
    lines.push(describe(consensusVote(
      { name: "solo", voters: ["only"], quorum: 1, voter: "only", vote: "approve" })));
    return { value: `${input.mode}:${describe(passed)}`, lines };
  }
  if (input.mode === "tie") {
    const voters = ["alice", "bob", "carol", "dave"];
    lines.push(describe(consensusVote(
      { name: "deadlock", voters, quorum: 3, voter: "alice", vote: "approve" })));
    lines.push(describe(consensusVote(
      { name: "deadlock", voters, quorum: 3, voter: "bob", vote: "approve" })));
    lines.push(describe(consensusVote(
      { name: "deadlock", voters, quorum: 3, voter: "carol", vote: "reject" })));
    const parked = consensusVote(
      { name: "deadlock", voters, quorum: 3, voter: "dave", vote: "reject" });
    lines.push(describe(parked));
    lines.push(attempt("after-parked", () => consensusVote(
      { name: "deadlock", voters, quorum: 3, voter: "alice", vote: "approve" })));
    return { value: `tie:${describe(parked)}`, lines };
  }
  if (input.mode === "no-quorum") {
    const voters = ["alice", "bob", "carol", "dave"];
    lines.push(describe(consensusVote(
      { name: "short", voters, quorum: 3, voter: "alice", vote: "approve" })));
    lines.push(describe(consensusVote(
      { name: "short", voters, quorum: 3, voter: "bob", vote: "reject" })));
    const parked = consensusVote(
      { name: "short", voters, quorum: 3, voter: "carol", vote: "reject" });
    lines.push(describe(parked));
    // Quorum unreachable: dave never votes, settled refuses.
    lines.push(attempt("after-parked", () => consensusVote(
      { name: "short", voters, quorum: 3, voter: "dave", vote: "approve" })));
    return { value: `no-quorum:${describe(parked)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("empty-voters", () => consensusVote(
      { name: "h1", voters: [], quorum: 1, voter: "x", vote: "approve" })));
    lines.push(attempt("dup-voters", () => consensusVote(
      { name: "h2", voters: ["x", "x"], quorum: 1, voter: "x", vote: "approve" })));
    lines.push(attempt("bad-voter", () => consensusVote(
      { name: "h3", voters: ["9bad"], quorum: 1, voter: "9bad", vote: "approve" })));
    lines.push(attempt("secret-voter", () => consensusVote(
      { name: "h4", voters: ["apiKey"], quorum: 1, voter: "apiKey", vote: "approve" })));
    lines.push(attempt("quorum-zero", () => consensusVote(
      { name: "h5", voters: ["a", "b"], quorum: 0, voter: "a", vote: "approve" })));
    lines.push(attempt("quorum-over", () => consensusVote(
      { name: "h6", voters: ["a", "b"], quorum: 3, voter: "a", vote: "approve" })));
    lines.push(attempt("quorum-fraction", () => consensusVote(
      { name: "h7", voters: ["a", "b"], quorum: 1.5, voter: "a", vote: "approve" })));
    lines.push(attempt("outside-list", () => consensusVote(
      { name: "h8", voters: ["a", "b"], quorum: 1, voter: "zzz", vote: "approve" })));
    lines.push(attempt("bad-vote", () => consensusVote({
      name: "h9", voters: ["a"], quorum: 1, voter: "a", vote: "meh",
    } as unknown as ConsensusVoteSpec)));
    lines.push(attempt("secret-name", () => consensusVote(
      { name: "apiKey", voters: ["a"], quorum: 1, voter: "a", vote: "approve" })));
    lines.push(attempt("secret-field", () => consensusVote({
      name: "h10", voters: ["a"], quorum: 1, voter: "a", vote: "approve", password: "y",
    } as unknown as ConsensusVoteSpec)));
    lines.push(attempt("unknown-field", () => consensusVote({
      name: "h11", voters: ["a"], quorum: 1, voter: "a", vote: "approve", retries: 3,
    } as unknown as ConsensusVoteSpec)));
    lines.push(attempt("oversized-reason", () => consensusVote(
      { name: "h12", voters: ["a"], quorum: 1, voter: "a", vote: "approve", reason: "x".repeat(513) })));
    const voters = ["first", "second", "third"];
    const a = consensusVote(
      { name: "hostile", voters, quorum: 2, voter: "first", vote: "approve" });
    lines.push(attempt("repeat", () => consensusVote(
      { name: "hostile", voters, quorum: 2, voter: "first", vote: "reject" })));
    lines.push(attempt("voters-drift", () => consensusVote(
      { name: "hostile", voters: ["first", "second", "other"], quorum: 2, voter: "second", vote: "approve" })));
    lines.push(attempt("quorum-drift", () => consensusVote(
      { name: "hostile", voters, quorum: 3, voter: "second", vote: "approve" })));
    const b = consensusVote(
      { name: "hostile", voters, quorum: 2, voter: "second", vote: "approve" });
    lines.push(`clean ${describe(a)}|${describe(b)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<ConsensusVoteSpec, ConsensusVoteResult>("consensusVote", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConsensusVoteSpec, ConsensusVoteResult>("consensusVote", {
        name: "d1", voters: ["a"], quorum: 1, voter: "a", vote: "approve", apiToken: "y",
      })));
    lines.push(attempt("direct-dup", () =>
      trap<ConsensusVoteSpec, ConsensusVoteResult>("consensusVote", {
        name: "d2", voters: ["a", "a"], quorum: 1, voter: "a", vote: "approve",
      })));
    const clean = consensusVote(
      { name: "direct", voters: ["only"], quorum: 1, voter: "only", vote: "approve" });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const voters = ["alice", "bob", "carol"];
    const a = consensusVote(
      { name: "kill", voters, quorum: 2, voter: "alice", vote: "approve" });
    const b = consensusVote(
      { name: "kill", voters, quorum: 2, voter: "bob", vote: "reject" });
    lines.push(describe(a), describe(b));
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 8; printf slow-done"] });
    const passed = consensusVote(
      { name: "kill", voters, quorum: 2, voter: "carol", vote: "approve" });
    return {
      value: `kill:${slow.stdout}:${describe(a)}|${describe(b)}|${describe(passed)}`,
      lines,
    };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
