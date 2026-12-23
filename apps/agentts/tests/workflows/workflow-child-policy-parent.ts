// Parent workflow for the parent-close policy suite (backlog
// slice 13): spawns one detached child under the policy named
// by input.policy. Each policy is a separate LITERAL call site
// (the extractor keys detached sites by the policy literal's
// presence), selected at runtime. Options: holdGate parks the
// parent at its own gate after spawning (so the child can start
// / hold before the parent closes); failAfter throws after
// spawning; syncToo also calls the same child workflow
// synchronously (proves sync + detached contracts for one child
// file coexist).
import { gate, run as runChild, type ChildHandle } from "../../src/agentts";
import type {
  ChildPolicyChildInput,
  ChildPolicyChildOutput,
} from "./workflow-child-policy-child";

export interface ChildPolicyParentInput {
  counterFile: string;
  policy: string;
  childMode: string;
  label: string;
  holdGate?: boolean;
  failAfter?: boolean;
  syncToo?: boolean;
}

export interface ChildPolicyParentOutput {
  childRunId: string;
  policy: string;
  status: string;
  syncLabel: string;
}

export default function run(input: ChildPolicyParentInput): ChildPolicyParentOutput {
  const childInput: ChildPolicyChildInput = {
    counterFile: input.counterFile,
    label: input.label,
    mode: input.childMode,
  };
  let handle: ChildHandle;
  if (input.policy === "terminate") {
    handle = runChild<ChildPolicyChildInput, ChildHandle>({
      workflow: "./workflow-child-policy-child.ts",
      input: childInput,
      parentClosePolicy: "terminate",
    });
  } else if (input.policy === "request-cancel") {
    handle = runChild<ChildPolicyChildInput, ChildHandle>({
      workflow: "./workflow-child-policy-child.ts",
      input: childInput,
      parentClosePolicy: "request-cancel",
    });
  } else if (input.policy === "abandon") {
    handle = runChild<ChildPolicyChildInput, ChildHandle>({
      workflow: "./workflow-child-policy-child.ts",
      input: childInput,
      parentClosePolicy: "abandon",
    });
  } else {
    throw new Error(`unknown policy ${input.policy}`);
  }
  let syncLabel = "";
  if (input.syncToo) {
    const sync = runChild<ChildPolicyChildInput, ChildPolicyChildOutput>({
      workflow: "./workflow-child-policy-child.ts",
      input: { counterFile: input.counterFile, label: `${input.label}:sync`, mode: "exec" },
    });
    syncLabel = sync.label;
  }
  if (input.holdGate) {
    gate({ question: "hold parent?" });
  }
  if (input.failAfter) {
    throw new Error(`parent failure after spawning ${handle.childRunId}`);
  }
  return {
    childRunId: handle.childRunId,
    policy: handle.parentClosePolicy,
    status: handle.status,
    syncLabel,
  };
}
