// Namespaces slice 20 detached child: appends its label
// and returns — the parent-close abandon leg proves the
// child queue entry inherits the parent's namespace.
// NOTE: no import from the parent workflow module (even
// type-only): the bundler would pull the parent's default
// export into the child bundle and the child would recurse.
import { exec } from "../../src/agentts";

interface ChildInput {
  mode: string;
  counterFile: string;
  label: string;
  n: number;
}
interface ChildResult {
  value: string;
  errorName: string;
  errorMessage: string;
}

export default function run(input: ChildInput): ChildResult {
  const r = exec({
    cmd: "sh",
    args: [
      "-c",
      'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"',
      "sh",
      input.counterFile,
      `child-${input.label}`,
    ],
  });
  return { value: r.stdout, errorName: "", errorMessage: "" };
}
