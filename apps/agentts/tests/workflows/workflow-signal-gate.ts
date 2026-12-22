// Named signal gate (signals + queries slice): the run suspends at
// gate({ signal: "approve", ... }) — always held, even under
// --gates auto — until an external agent delivers that exact name
// via `agentts signal <runId> approve '{"answer":"approve"}'`.
// `agentts query <runId>` reads the pending signal mid-flight.

import { gate } from "../../src/agentts";

export interface RunResult {
  answer: string;
}

export default function run(): RunResult {
  const g = gate({
    question: "approve the plan?",
    options: ["approve", "reject"],
    signal: "approve",
  });
  return { answer: g.answer };
}
