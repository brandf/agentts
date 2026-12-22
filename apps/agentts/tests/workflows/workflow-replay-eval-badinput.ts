// Replay/eval hostile fixture (backlog slice 6): an entry
// contract the recorded input does not satisfy. Replaying a
// workflow-replay-eval recording against this workflow must
// refuse named at enqueue (input validation on the submit path),
// with nothing enqueued — never a mid-drive surprise.
import { exec } from "../../src/agentts";

export interface BadInput {
  other: number;
}

export interface BadResult {
  echoed: string;
}

export default function run(input: BadInput): BadResult {
  const e = exec({ cmd: "echo", args: [String(input.other)] });
  return { echoed: e.stdout.trim() };
}
