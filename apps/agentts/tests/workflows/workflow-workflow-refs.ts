// Reusable versioned workflows fixture (next-slices
// 2026-12-23 slice 7): the workflow published under pinned
// refs in test-workflow-refs.ts. Modes:
//  - "echo": exec-append the label once, return
//    { value: "<label>:<n>", doubled: 2n }.
//  - "steps": exec a, slow exec b (b-start, sleep, b), exec
//    c — the cross-shift leg SIGKILLs the driver during b.
import { exec } from "../../src/agentts";

export interface WorkflowRefInput {
  mode: string;
  counterFile: string;
  label: string;
  n: number;
  slowSec?: number;
}
export interface WorkflowRefResult {
  value: string;
  doubled: number;
}

function append(counterFile: string, label: string): string {
  const r = exec({
    cmd: "sh",
    args: ["-c", 'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"', "sh", counterFile, label],
  });
  return r.stdout;
}

function appendSlow(counterFile: string, label: string, slowSec: number): string {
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

export default function run(input: WorkflowRefInput): WorkflowRefResult {
  if (input.mode === "steps") {
    append(input.counterFile, "a");
    appendSlow(input.counterFile, "b", input.slowSec ?? 0);
    append(input.counterFile, "c");
    return { value: "steps-done", doubled: input.n * 2 };
  }
  append(input.counterFile, input.label);
  return { value: `${input.label}:${input.n}`, doubled: input.n * 2 };
}
