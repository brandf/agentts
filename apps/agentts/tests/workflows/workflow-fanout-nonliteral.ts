// Dynamic fanout hostile fixture (next-slices slice 7): the
// child-workflow path is a runtime string, not a literal —
// extraction must refuse it named (the branch count/inputs are
// runtime data, the child code is pinned at submit).
import { fanout } from "../../src/agentts";
import type {
  FanoutChildInput,
  FanoutChildResult,
} from "./workflow-fanout-child";

export interface FanoutNonliteralInput {
  counterFile: string;
  workflow: string;
}

export interface FanoutNonliteralResult {
  value: string;
}

export default function run(input: FanoutNonliteralInput): FanoutNonliteralResult {
  const outcomes = fanout<FanoutChildInput, FanoutChildResult>(
    [{ id: "a", counterFile: input.counterFile, n: 1 }],
    input.workflow,
  );
  return { value: `ran:${outcomes.length}` };
}
