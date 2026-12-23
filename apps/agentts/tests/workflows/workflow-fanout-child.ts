// Dynamic fanout child workflow (next-slices slice 7): one
// child run per fanout branch. Appends `child-<id>` to the
// counter file (exactly-once proof from outside the journal),
// optionally sleeps (the cross-shift kill leg kills the driver
// during that sleep), optionally storePuts (the namespace leg
// proves the child inherits the parent's namespace), and
// optionally throws (partial-failure legs).
import { exec, storePut } from "../../src/agentts";

export interface FanoutChildInput {
  id: string;
  counterFile: string;
  n: number;
  fail?: boolean;
  slowSeconds?: number;
  storeKey?: string;
}

export interface FanoutChildResult {
  id: string;
  doubled: number;
  label: string;
}

export default function run(input: FanoutChildInput): FanoutChildResult {
  const r = exec({
    cmd: "sh",
    args: [
      "-c",
      'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"',
      "sh",
      input.counterFile,
      `child-${input.id}`,
    ],
  });
  if (r.exitCode !== 0) {
    throw new Error(`child ${input.id} append exec failed: exit ${r.exitCode}`);
  }
  if (input.slowSeconds !== undefined && input.slowSeconds > 0) {
    exec({ cmd: "sh", args: ["-c", `sleep ${input.slowSeconds}`] });
  }
  if (input.storeKey !== undefined) {
    storePut({ key: input.storeKey, value: { branch: input.id }, tags: ["fanout"] });
  }
  if (input.fail === true) {
    throw new Error(`child ${input.id} exploded`);
  }
  return { id: input.id, doubled: input.n * 2, label: `child-${input.id}` };
}
