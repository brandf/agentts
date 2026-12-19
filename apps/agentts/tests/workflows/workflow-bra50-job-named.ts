// Fixture for BRA-50 §C/§D: a workflow with a single job trap
// naming a registered agent. The host resolves the name through
// the worker registry (Design 1) to the session that currently
// holds the agent, journals `job-name-resolved`, and stamps the
// resolved session on the Job record as `targetSession`.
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
  const r = job<EchoInput, EchoResult>({ spec: "bra50-echo", input, targetName: "meroki" });
  return { value: r.value };
}
