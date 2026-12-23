// Nested detached children (backlog slice 13): this workflow
// spawns a detached abandon child of ITSELF (same file) until
// input.generations runs out, counting each generation via
// exec. With generations large it is the depth-cap hostile
// case: the spawn past MAX_CHILD_DEPTH is refused named and
// that generation fails, the chain stops.
import { exec, run as runChild, type ChildHandle } from "../../src/agentts";

export interface ChildPolicyNestedInput {
  counterFile: string;
  generations: number;
  label: string;
}

export interface ChildPolicyNestedOutput {
  label: string;
  childRunId: string;
}

const SCRIPT =
  'f="$1"; n=$(cat "$f" 2>/dev/null || echo 0); n=$((n+1)); ' +
  'printf %s "$n" > "$f"; printf "%s\\n" "$2" >> "$f.log"; ' +
  'printf "count=%s\\n" "$n"';

export default function run(input: ChildPolicyNestedInput): ChildPolicyNestedOutput {
  exec({ cmd: "sh", args: ["-c", SCRIPT, "sh", input.counterFile, input.label] });
  if (input.generations <= 0) {
    return { label: input.label, childRunId: "" };
  }
  const handle = runChild<ChildPolicyNestedInput, ChildHandle>({
    workflow: "./workflow-child-policy-nested.ts",
    input: {
      counterFile: input.counterFile,
      generations: input.generations - 1,
      label: `${input.label}.1`,
    },
    parentClosePolicy: "abandon",
  });
  return { label: input.label, childRunId: handle.childRunId };
}
