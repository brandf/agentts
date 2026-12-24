// Dynamic fanout child workflow (next-slices slice 7): one
// child run per fanout branch. Appends `child-<id>` to the
// counter file (exactly-once proof from outside the journal),
// optionally waits for a release file BEFORE appending (the
// cross-shift kill leg kills the driver while the middle
// branch is held there, then creates the release file so the
// restart appends exactly once — a sleep-then-append race
// under load either timed out the overlap wait or duplicated
// the append when the kill landed after the effect but before
// its journal record), optionally storePuts (the namespace
// leg proves the child inherits the parent's namespace), and
// optionally throws (partial-failure legs).
import { exec, storePut } from "../../src/agentts";

export interface FanoutChildInput {
  id: string;
  counterFile: string;
  n: number;
  fail?: boolean;
  slowSeconds?: number;
  releaseFile?: string;
  storeKey?: string;
}

export interface FanoutChildResult {
  id: string;
  doubled: number;
  label: string;
}

export default function run(input: FanoutChildInput): FanoutChildResult {
  if (input.releaseFile !== undefined) {
    // Held before the append effect: the kill leg SIGKILLs the
    // driver here, creates the release file, and the restart
    // replays into the append exactly once. Bounded wait so a
    // dead test cannot hang the branch forever.
    const w = exec({
      cmd: "sh",
      args: [
        "-c",
        'i=0; while [ ! -e "$1" ]; do i=$((i+1)); if [ $i -gt 6000 ]; then echo release-timeout >&2; exit 3; fi; sleep 0.05; done; printf released',
        "sh",
        input.releaseFile,
      ],
    });
    if (w.exitCode !== 0) {
      throw new Error(`child ${input.id} release wait failed: exit ${w.exitCode}`);
    }
  }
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
