// Replay-of-state-edit divergence fixture: the "new code"
// under eval publishes state (trap-0) and returns before
// the gate the recorded run was edited at, so the recorded
// edit's apply point (trap-1) is never dispatched in the
// replay. The diff must name the edit NOT honored with its
// edited fields — the divergence is the unreached edit, not
// a silent state loss. Same input/output shape as
// workflow-state-edit.ts so the recorded input replays
// against it.
import { setRunState } from "../../src/agentts";

export interface ReplayStateEditInput {
  mode: string;
  counterFile: string;
}

export interface ReplayStateEditResult {
  value: string;
  answer: string;
  stateJson: string;
  notes: string[];
}

export default function run(input: ReplayStateEditInput): ReplayStateEditResult {
  void input;
  const state = setRunState({ plan: "draft", attempts: 1, note: "orig" });
  return {
    value: "early-return",
    answer: "",
    stateJson: JSON.stringify(state),
    notes: [],
  };
}
