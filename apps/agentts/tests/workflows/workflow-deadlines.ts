// Deadline-forecast test workflow (next-slices slice 3):
// mode "gate" suspends at a named-signal gate (a live run
// whose forecast can be checked pre-miss); mode "exec"
// appends its label; mode "slow" sleeps inside the exec
// (SIGKILL cross-shift); mode "mock-pure" has no traps.
import { exec, gate } from "../../src/agentts";

export interface RunInput {
  counterFile: string;
  label: string;
  mode?: string;
}

export interface RunResult {
  value: string;
}

function append(counterFile: string, label: string): string {
  const r = exec({
    cmd: "sh",
    args: ["-c", 'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"', "sh", counterFile, label],
  });
  return r.stdout;
}

export default function run(input: RunInput): RunResult {
  if (input.mode === "mock-pure") return { value: input.label };
  if (input.mode === "gate") {
    gate({ question: "proceed?", options: ["approve", "reject"], signal: "proceed" });
    return { value: append(input.counterFile, input.label) };
  }
  if (input.mode === "slow") {
    const r = exec({
      cmd: "sh",
      args: [
        "-c",
        'printf "%s\\n" "$2" >> "$1"; sleep 3; printf "%s\\n" "done" >> "$1"; printf "%s" "$2"',
        "sh",
        input.counterFile,
        input.label,
      ],
    });
    return { value: r.stdout };
  }
  return { value: append(input.counterFile, input.label) };
}
