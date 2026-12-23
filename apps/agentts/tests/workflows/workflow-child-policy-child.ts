// Child workflow for the parent-close policy suite (backlog
// slice 13). Modes:
//   exec         — count via real exec, return.
//   gate-exec    — hold at a gate, then count. No catch: a
//                  delivered cancellation propagates.
//   gate-cleanup — hold at a gate; catch CancellationError,
//                  run a cleanup exec (label:cleanup), return
//                  cleaned=true. The request-cancel proof.
//   fail         — count, then throw.
import { exec, gate } from "../../src/agentts";

export interface ChildPolicyChildInput {
  counterFile: string;
  label: string;
  mode: string;
}

export interface ChildPolicyChildOutput {
  label: string;
  cleaned: boolean;
  count: string;
}

const SCRIPT =
  'f="$1"; n=$(cat "$f" 2>/dev/null || echo 0); n=$((n+1)); ' +
  'printf %s "$n" > "$f"; printf "%s\\n" "$2" >> "$f.log"; ' +
  'printf "count=%s\\n" "$n"';

function count(input: ChildPolicyChildInput, label: string): string {
  const r = exec({ cmd: "sh", args: ["-c", SCRIPT, "sh", input.counterFile, label] });
  return r.stdout.trim();
}

export default function run(input: ChildPolicyChildInput): ChildPolicyChildOutput {
  if (input.mode === "gate-exec") {
    gate({ question: `proceed ${input.label}?` });
    return { label: input.label, cleaned: false, count: count(input, input.label) };
  }
  if (input.mode === "gate-cleanup") {
    try {
      gate({ question: `proceed ${input.label}?` });
    } catch (e) {
      if ((e as Error).name !== "CancellationError") throw e;
      return {
        label: input.label,
        cleaned: true,
        count: count(input, `${input.label}:cleanup`),
      };
    }
    return { label: input.label, cleaned: false, count: count(input, input.label) };
  }
  const c = count(input, input.label);
  if (input.mode === "fail") {
    throw new Error(`child policy test failure from ${input.label}`);
  }
  return { label: input.label, cleaned: false, count: c };
}
