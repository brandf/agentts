// Fixture for BRA-50 §D D6: a workflow with a single job trap
// naming a freshly registered agent ("meroki-3") — the direct
// adapter case, where the name is live at drive time (the
// original "meroki" was closed by the D5 reassign cases).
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
  const r = job<EchoInput, EchoResult>({ spec: "bra50-echo", input, targetName: "meroki-3" });
  return { value: r.value };
}
