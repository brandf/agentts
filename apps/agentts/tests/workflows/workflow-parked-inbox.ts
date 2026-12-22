// Parked-decision inbox test workflow (backlog slice 5): suspends
// at a human gate (mode "gate", held under --gates hold) or a named
// signal gate (mode "signal", always held) with a declared
// question + options, so the inbox item's context and the resume
// answer validation are provable from outside.
import { gate } from "../../src/agentts";

export interface RunInput {
  mode: string;
  question: string;
}

export interface RunResult {
  answer: string;
}

export default function run(input: RunInput): RunResult {
  const g = gate({
    question: input.question,
    options: ["approve", "reject"],
    ...(input.mode === "signal" ? { signal: "approve-plan" } : {}),
  });
  return { answer: g.answer };
}
