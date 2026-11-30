// Fixture for BRA-211b §C/§D: a workflow with a single job trap
// targeting `owner`. The host resolves it to the run's `owner`
// field at dispatch (see Host.resolveJobTarget) and journals
// `job-owner-resolved`; the enqueueing adapter stamps the resolved
// session on the Job record as `targetSession`.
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
  const r = job<EchoInput, EchoResult>({ spec: "bra211b-echo", input, target: "owner" });
  return { value: r.value };
}
