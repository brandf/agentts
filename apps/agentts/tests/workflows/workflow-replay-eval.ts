// Replay/eval fixture (backlog slice 6): the recorded run. A
// decide trap (the prompt under eval), a sleep trap, and an
// optional throw after both traps — so a replay can be scored
// identical, answer-changed (a different canned decide),
// arg-changed (the v2 workflow), and against a failed recording
// replayed into the fixed v2. (No exec: the mock adapter cans
// exec answers, which would hide answer diffs.)
import { decide, sleep } from "../../src/agentts";

export interface ReplayEvalInput {
  word: string;
  fail: boolean;
}

export interface ReplayEvalDecision {
  choice: string;
  confidence: number;
}

export interface ReplayEvalResult {
  choice: string;
  echoed: string;
}

export default function run(input: ReplayEvalInput): ReplayEvalResult {
  const d = decide<ReplayEvalDecision>({
    question: "revise or keep the draft?",
    options: ["revise", "keep"],
  });
  sleep({ ms: 1000 });
  if (input.fail) throw new Error("replay-eval boom");
  return { choice: d.choice, echoed: input.word };
}
