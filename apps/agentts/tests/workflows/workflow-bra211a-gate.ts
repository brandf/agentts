// Fixture for BRA-211a §D: a workflow that suspends at a gate, so the
// run can be cancelled while held. Submit with --gates hold and drive
// with `queue run --gates hold`; the run suspends at the gate (held)
// instead of completing. Cancelling it then proves the driver never
// drives a cancelled run again.
import { gate } from "../../src/agentts";

export interface Bra211aGateOutput {
  answer: string;
}

export default function bra211aGate(): Bra211aGateOutput {
  const a = gate({ question: "proceed?", options: ["yes", "no"] });
  return { answer: a.answer };
}
