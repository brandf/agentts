// Fixture for BRA-211b §C/§D: a workflow with a single job trap
// targeting a NAMED session. Only "owner" is a target today — the
// host refuses any other value loudly (named targets belong to
// BRA-50), so a run of this workflow fails at the job trap with
// the refusal as its error.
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
  const r = job<EchoInput, EchoResult>({ spec: "bra211b-echo", input, target: "session-alice" });
  return { value: r.value };
}
