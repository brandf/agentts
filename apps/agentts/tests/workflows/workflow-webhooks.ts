// Webhook-trigger test workflow (next-slices slice 2):
// appends its label via a real exec (direct adapter) so
// "started exactly once" is provable from outside the
// journal. Input arrives as the payload itself or through
// the webhook's --input template ({{payload.<path>}}).
// mode "slow" sleeps inside the exec — the SIGKILL
// cross-shift leg; mode "mock-pure" has no traps.
import { exec } from "../../src/agentts";

export interface RunInput {
  counterFile: string;
  label: string;
  mode?: string;
}

export interface RunResult {
  value: string;
}

export default function run(input: RunInput): RunResult {
  if (input.mode === "mock-pure") {
    return { value: input.label };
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
  const r = exec({
    cmd: "sh",
    args: ["-c", 'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"', "sh", input.counterFile, input.label],
  });
  return { value: r.stdout };
}
