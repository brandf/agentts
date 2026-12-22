// Idempotency-key test workflow (backlog slice 9): mode "exec"
// increments a counter file via a real exec (direct adapter), so
// "the duplicate submit never executed a second run" is provable
// from outside the journal; mode "gate" first suspends at a
// named-signal gate (always held), so a duplicate can be
// submitted while the original is parked.
import { exec, gate } from "../../src/agentts";

export interface RunInput {
  counterFile: string;
  mode: string;
}

export interface RunResult {
  count: string;
}

const SCRIPT =
  'f="$1"; n=$(cat "$f" 2>/dev/null || echo 0); n=$((n+1)); ' +
  'printf %s "$n" > "$f"; printf "count=%s\\n" "$n"';

export default function run(input: RunInput): RunResult {
  if (input.mode === "gate") {
    gate({ question: "proceed?", options: ["approve", "reject"], signal: "proceed" });
  }
  const r = exec({ cmd: "sh", args: ["-c", SCRIPT, "sh", input.counterFile] });
  return { count: r.stdout.trim() };
}
