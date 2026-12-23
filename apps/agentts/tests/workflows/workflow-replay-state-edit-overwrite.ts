// Replay-of-state-edit divergence fixture: the "new code"
// under eval reaches the gate (so the recorded edit is
// honored before it) and then overwrites the whole state
// document after resume. The diff must diverge while still
// naming the edited fields as honored — the final-state
// difference is the new code's overwrite, attributed
// correctly. Same input/output shape as
// workflow-state-edit.ts so the recorded input replays
// against it.
import { exec, gate, getRunState, setRunState } from "../../src/agentts";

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
  setRunState({ plan: "draft", attempts: 1, note: "orig" });
  const g = gate({ question: "ship this plan?", options: ["approve", "reject"] });
  setRunState({ plan: "v2", attempts: 9 });
  const state = getRunState();
  const plan = typeof state.plan === "string" ? state.plan : "missing";
  const r = exec({
    cmd: "sh",
    args: [
      "-c",
      'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"',
      "sh",
      input.counterFile,
      `observed-${plan}`,
    ],
  });
  return {
    value: r.stdout,
    answer: g.answer,
    stateJson: JSON.stringify(state),
    notes: [],
  };
}
