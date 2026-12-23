// Parent for the saga cancellation leg (backlog slice 17):
// spawns workflow-saga.ts (mode gate-cancel) as a detached
// request-cancel child, then holds at its own gate so the
// test can cancel the parent — the child receives a
// catchable CancellationError at its gate trap, its saga
// rolls back step a, and the child ends cancelled.
import { gate, run as runChild } from "../../src/agentts";
import type { ChildHandle } from "../../src/agentts";
import type { SagaInput } from "./workflow-saga";

export interface SagaParentInput {
  counterFile: string;
}

export interface SagaParentOutput {
  childRunId: string;
  policy: string;
}

export default function run(input: SagaParentInput): SagaParentOutput {
  const handle = runChild<SagaInput, ChildHandle>({
    workflow: "./workflow-saga.ts",
    input: { mode: "gate-cancel", counterFile: input.counterFile },
    parentClosePolicy: "request-cancel",
  });
  gate({ question: "hold parent?" });
  return { childRunId: handle.childRunId, policy: handle.parentClosePolicy };
}
