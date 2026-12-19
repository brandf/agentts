// Fixture for BRA-50 §C/§D: a workflow with a single job trap
// naming an agent whose bound worker has gone dark (closed).
// The name still resolves — to its last-seen session — so the
// job waits tagged to that session, not silently re-routed.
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
  const r = job<EchoInput, EchoResult>({ spec: "bra50-echo", input, targetName: "dark" });
  return { value: r.value };
}
