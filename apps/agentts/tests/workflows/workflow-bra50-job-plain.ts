// Fixture for BRA-50 §C/§D: a workflow with a single UNTARGED
// job trap (no `target` or `targetName` field) — today's behavior,
// unchanged. The host passes the arg through untouched: no
// `job-name-resolved` event, no tag on the Job record.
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
  const r = job<EchoInput, EchoResult>({ spec: "bra50-echo", input });
  return { value: r.value };
}
