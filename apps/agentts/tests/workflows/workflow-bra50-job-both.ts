// Fixture for BRA-50 §C: a workflow with a single job trap
// naming BOTH a target and a name. One dispatch target per job —
// the host refuses it loudly at dispatch, so a run of this
// workflow fails at the job trap and enqueues nothing.
import { job } from "../../src/agentts";

export interface EchoInput {
  value: string;
}
export interface EchoResult {
  value: string;
}
export interface RunResult {
  value: string;
}

export default function run(input: EchoInput): RunResult {
  const r = job<EchoInput, EchoResult>({ spec: "bra50-echo", input, target: "owner", targetName: "meroki" });
  return { value: r.value };
}
