// Replay/eval branch fixture (backlog slice 6): two decide traps
// inside all() branches, so the recorded trap sequence lives in
// combinator branch journals (fork-0/branch-0, fork-0/branch-1),
// not the root journal. A replay diff must collect and score the
// branch traps by branch path + ordinal, not just the root.
import { all, decide } from "../../src/agentts";

export interface BranchDecision {
  choice: string;
  confidence: number;
}

export interface BranchResult {
  joined: string;
}

export default function run(): BranchResult {
  const outcomes = all([
    () =>
      decide<BranchDecision>({
        question: "revise or keep branch a?",
        options: ["revise", "keep"],
      }).choice,
    () =>
      decide<BranchDecision>({
        question: "revise or keep branch b?",
        options: ["revise", "keep"],
      }).choice,
  ]);
  return {
    joined: outcomes.map((o) => (o.ok ? o.value : "failed")).join("+"),
  };
}
