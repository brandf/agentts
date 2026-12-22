// Automation test workflow (backlog slice 11): mode "exec"
// increments a counter file and appends its label to
// <counterFile>.log via a real exec (direct adapter), so "the
// rule started this run, exactly once, in this order" is
// provable from outside the journal; mode "fail" throws after
// counting (a workflow-failed source); mode "gate" first
// suspends at a named-signal gate (a gate-held source). `note`
// is echoed in the result so input placeholder substitution
// ({{runId}} etc.) is provable from the triggered run's output.
import { exec, gate } from "../../src/agentts";

export interface RunInput {
  counterFile: string;
  mode: string;
  label: string;
  note?: string;
}

export interface RunResult {
  count: string;
  label: string;
  note: string;
}

const SCRIPT =
  'f="$1"; n=$(cat "$f" 2>/dev/null || echo 0); n=$((n+1)); ' +
  'printf %s "$n" > "$f"; printf "%s\\n" "$2" >> "$f.log"; ' +
  'printf "count=%s\\n" "$n"';

export default function run(input: RunInput): RunResult {
  if (input.mode === "gate") {
    gate({ question: "proceed?", options: ["approve", "reject"], signal: "proceed" });
  }
  const r = exec({
    cmd: "sh",
    args: ["-c", SCRIPT, "sh", input.counterFile, input.label],
  });
  if (input.mode === "fail") {
    throw new Error(`automation test failure from ${input.label}`);
  }
  return {
    count: r.stdout.trim(),
    label: input.label,
    note: input.note ?? "",
  };
}
