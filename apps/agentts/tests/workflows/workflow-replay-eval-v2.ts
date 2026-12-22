// Replay/eval fixture v2 (backlog slice 6): the new prompt/code
// under eval. Same input/output contract as workflow-replay-eval,
// but the decide prompt is reworded (arg-changed at trap 0), the
// sleep is longer (arg-changed at trap 1), an extra gate trap
// runs before the return (extra-in-replay at trap 2, auto-answered
// under the mock adapter), the echoed word is prefixed, and the
// throw is fixed — replaying a failed v1 recording against v2
// completes, and the diff names status + output.
import { decide, gate, sleep } from "../../src/agentts";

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
    question: "keep the draft as-is, or revise it first?",
    options: ["revise", "keep"],
  });
  sleep({ ms: 2000 });
  gate({ question: "ship the replayed draft?", options: ["yes", "no"] });
  return { choice: d.choice, echoed: `v2-${input.word}` };
}
