// Fixture for BRA-50 §C: a workflow with a single job trap
// naming an agent whose name was explicitly closed. A closed
// name never resolves — the host refuses it loudly at dispatch,
// so a run of this workflow fails at the job trap with the
// refusal as its error and enqueues nothing.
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
  const r = job<EchoInput, EchoResult>({ spec: "bra50-echo", input, targetName: "doomed" });
  return { value: r.value };
}
