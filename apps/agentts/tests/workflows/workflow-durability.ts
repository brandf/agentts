// Durability modes test workflow (next-slices 2026-12-23
// slice 6). Modes:
//  - "steps": exec a, exec b (b-start, sleep slowSec, b),
//    exec c — the kill legs SIGKILL the driver during b.
//  - "gate-steps": exec a, human gate, then the slow b + c —
//    the clean-exit leg parks held (driver exits, async
//    buffer flushes), then the answer drives it home; the
//    recorded-tail kill leg kills during b after the gate.
//  - "can": exec gen-<n>, continueAsNew until n=1, exec
//    final — the successor must inherit the mode.
//  - "child": spawn one detached (abandon) child, exec
//    parent — the child entry must inherit the mode.
//  - "mock-pure": no exec/gate, a plain return — mock leg
//    proves an async run completes + flushes under mock.
import {
  continueAsNew,
  exec,
  gate,
  run as runChild,
  type ChildHandle,
} from "../../src/agentts";
import type {
  DurabilityChildInput,
  DurabilityChildResult,
} from "./workflow-durability-child";

export interface DurabilityInput {
  mode: string;
  counterFile: string;
  slowSec?: number;
  n?: number;
}
export interface DurabilityResult {
  value: string;
  childRunId: string;
}

function append(counterFile: string, label: string): string {
  const r = exec({
    cmd: "sh",
    args: ["-c", 'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"', "sh", counterFile, label],
  });
  return r.stdout;
}

function appendSlow(counterFile: string, label: string, slowSec: number): string {
  // Sleep only on the first attempt: a re-dispatch after the
  // driver kill sees the start marker and finishes at once,
  // so restart legs never wait out the full slow window.
  const r = exec({
    cmd: "sh",
    args: [
      "-c",
      'if grep -qx "$2-start" "$1" 2>/dev/null; then printf "%s\\n" "$2" >> "$1"; else printf "%s-start\\n" "$2" >> "$1"; sleep "$3"; printf "%s\\n" "$2" >> "$1"; fi; printf "%s" "$2"',
      "sh",
      counterFile,
      label,
      String(slowSec),
    ],
  });
  return r.stdout;
}

export default function run(input: DurabilityInput): DurabilityResult {
  const cf = input.counterFile;
  const slow = input.slowSec ?? 0;
  if (input.mode === "steps" || input.mode === "gate-steps") {
    append(cf, "a");
    if (input.mode === "gate-steps") {
      gate({ question: "continue?", options: ["yes", "no"] });
    }
    appendSlow(cf, "b", slow);
    append(cf, "c");
    return { value: "steps-done", childRunId: "" };
  }
  if (input.mode === "can") {
    const n = input.n ?? 0;
    append(cf, `gen-${n}`);
    if (n < 1) {
      const next = continueAsNew<DurabilityInput>({
        input: { mode: "can", counterFile: cf, n: n + 1 },
      });
      return { value: `continued:${next.successorRunId}:${next.generation}`, childRunId: "" };
    }
    append(cf, "final");
    return { value: "can-done", childRunId: "" };
  }
  if (input.mode === "child") {
    const handle = runChild<DurabilityChildInput, ChildHandle>({
      workflow: "./workflow-durability-child.ts",
      input: { counterFile: cf, label: "child" },
      parentClosePolicy: "abandon",
    });
    append(cf, "parent");
    return { value: "child-spawned", childRunId: handle.childRunId };
  }
  if (input.mode === "sync-child") {
    const sync = runChild<DurabilityChildInput, DurabilityChildResult>({
      workflow: "./workflow-durability-child.ts",
      input: { counterFile: cf, label: "sync-child" },
    });
    append(cf, "parent");
    return { value: sync.value, childRunId: "" };
  }
  if (input.mode === "mock-pure") {
    return { value: "mock-pure-done", childRunId: "" };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
