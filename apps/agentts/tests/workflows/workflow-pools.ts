// Concurrency-pool test workflow (next-slices slice 1):
// mode "exec" appends its label via a real exec (direct
// adapter), so admission order is provable from outside the
// journal; mode "gate" first suspends at a named-signal gate
// (always held — a held run occupies its pool slot); mode
// "slow" appends, sleeps inside the exec, appends done —
// the SIGKILL cross-shift leg; mode "mock-pure" has no traps.
import { exec, gate } from "../../src/agentts";

export interface RunInput {
  counterFile: string;
  mode: string;
  label: string;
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
  if (input.mode === "mock-pure") {
    return { value: input.label };
  }
  return { value: append(input.counterFile, input.label) };
}
