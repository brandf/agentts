// Non-literal handoff target: extraction must refuse named.
import { handoff } from "../../src/agentts";

export interface NonliteralInput { target: string }
export interface NonliteralOut { value: string }

export default function run(input: NonliteralInput): NonliteralOut {
  const r = handoff({ to: input.target, context: { mode: "basic" } });
  return { value: String(r.returned) };
}
