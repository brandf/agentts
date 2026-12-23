// Hostile parent-close policies (backlog slice 13):
//   mode "wrapper" — garbage policy through run(): refused
//     named by the wrapper before any trap, catchable, nothing
//     started. Returns the refusal message.
//   mode "direct" — garbage policy through a direct trap()
//     call, bypassing the wrapper: the host refuses named at
//     dispatch and the run fails with that message.
import { run as runChild, type ChildHandle } from "../../src/agentts";
import type { ChildPolicyChildInput } from "./workflow-child-policy-child";

declare function trap<Input, Output>(type: string, arg: unknown): Output;

export interface ChildPolicyHostileInput {
  counterFile: string;
  mode: string;
}

export interface ChildPolicyHostileOutput {
  refused: string;
}

export default function run(input: ChildPolicyHostileInput): ChildPolicyHostileOutput {
  const childInput: ChildPolicyChildInput = {
    counterFile: input.counterFile,
    label: "hostile",
    mode: "exec",
  };
  if (input.mode === "direct") {
    const h = trap<ChildPolicyChildInput, ChildHandle>("run", {
      workflow: "./workflow-child-policy-child.ts",
      input: childInput,
      parentClosePolicy: "kill",
    });
    return { refused: `not refused: ${h.childRunId}` };
  }
  try {
    runChild<ChildPolicyChildInput, ChildHandle>({
      workflow: "./workflow-child-policy-child.ts",
      input: childInput,
      // Deliberately garbage — the cast is the hostile act.
      parentClosePolicy: "kill" as never,
    });
    return { refused: "not refused" };
  } catch (e) {
    return { refused: (e as Error).message };
  }
}
