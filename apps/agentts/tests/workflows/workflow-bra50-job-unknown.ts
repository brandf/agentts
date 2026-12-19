// Fixture for BRA-50 §C/§D: a workflow with a single job trap
// naming an agent that was never registered. The host refuses it
// loudly at dispatch (the registry 404s the name), so a run of
// this workflow fails at the job trap with the refusal as its
// error and enqueues nothing.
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
  const r = job<EchoInput, EchoResult>({ spec: "bra50-echo", input, targetName: "ghost" });
  return { value: r.value };
}
