// Reusable versioned workflows parent fixture (next-slices
// 2026-12-23 slice 7): calls the published echo workflow by
// pinned ref from inside a workflow. Modes:
//  - "sync-ref": run({workflow:"ref:echo@1.0.0"}) sync child.
//  - "sync-ref-bad-input": n=-5 violates the declared input
//    schema (minimum 0) — caught named, no child started.
//  - "sync-ref-unknown": ref:missing@1.0.0 — caught named.
//  - "detached-ref": detached ref child (abandon).
//  - "fanout-ref": fanout child-workflow form over the ref.
import { fanout, run as runChild, type ChildHandle } from "../../src/agentts";
import type {
  WorkflowRefInput,
  WorkflowRefResult,
} from "./workflow-workflow-refs";

export interface WorkflowRefParentInput {
  mode: string;
  counterFile: string;
  label: string;
  n: number;
}
export interface WorkflowRefParentResult {
  value: string;
  doubled: number;
  childRunId: string;
}

function childInput(input: WorkflowRefParentInput, n: number): WorkflowRefInput {
  return { mode: "echo", counterFile: input.counterFile, label: input.label, n };
}

export default function run(
  input: WorkflowRefParentInput,
): WorkflowRefParentResult {
  if (input.mode === "sync-ref") {
    const child = runChild<WorkflowRefInput, WorkflowRefResult>({
      workflow: "ref:echo@1.0.0",
      input: childInput(input, input.n),
    });
    return { value: child.value, doubled: child.doubled, childRunId: "" };
  }
  if (input.mode === "sync-ref-bad-input") {
    try {
      const child = runChild<WorkflowRefInput, WorkflowRefResult>({
        workflow: "ref:echo@1.0.0",
        input: childInput(input, -5),
      });
      return { value: `UNREACHABLE:${child.value}`, doubled: child.doubled, childRunId: "" };
    } catch (e) {
      const rec = e as { name?: string; message?: string };
      return {
        value: `caught:${rec.name ?? "Error"}:${rec.message ?? String(e)}`,
        doubled: 0,
        childRunId: "",
      };
    }
  }
  if (input.mode === "sync-ref-unknown") {
    try {
      const child = runChild<WorkflowRefInput, WorkflowRefResult>({
        workflow: "ref:missing@1.0.0",
        input: childInput(input, input.n),
      });
      return { value: `UNREACHABLE:${child.value}`, doubled: child.doubled, childRunId: "" };
    } catch (e) {
      const rec = e as { name?: string; message?: string };
      return {
        value: `caught:${rec.name ?? "Error"}:${rec.message ?? String(e)}`,
        doubled: 0,
        childRunId: "",
      };
    }
  }
  if (input.mode === "detached-ref") {
    const handle = runChild<WorkflowRefInput, ChildHandle>({
      workflow: "ref:echo@1.0.0",
      input: childInput(input, input.n),
      parentClosePolicy: "abandon",
    });
    return { value: "detached-spawned", doubled: 0, childRunId: handle.childRunId };
  }
  if (input.mode === "fanout-ref") {
    const results = fanout<WorkflowRefInput, WorkflowRefResult>(
      [childInput(input, 1), childInput(input, 2)],
      "ref:echo@1.0.0",
      { name: "ref-panel", partialFailure: "fail-fast" },
    );
    return {
      value: results.map((r) => r.value.value).join("+"),
      doubled: results.reduce((sum, r) => sum + r.value.doubled, 0),
      childRunId: "",
    };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
