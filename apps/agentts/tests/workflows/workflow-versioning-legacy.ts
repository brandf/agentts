// Pre-patch legacy workflow (backlog slice 19): the code
// as it stood before patched("v2-scoring") existed — the
// old branch unconditionally, no lifecycle trap. Replaying
// a settled run of THIS file against workflow-versioning.ts
// is the old-branch proof: the replay's history predates
// the patch, so patched() returns false and the recorded
// trap sequence reproduces. Same input/result contract as
// the new workflow so replay input validation passes.
import { exec } from "../../src/agentts";

export interface VersioningInput {
  mode: string;
  counterFile: string;
  n: number;
}

export interface VersioningResult {
  value: string;
  errorName: string;
  errorMessage: string;
  notes: string[];
}

export default function run(input: VersioningInput): VersioningResult {
  const r = exec({
    cmd: "sh",
    args: [
      "-c",
      'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"',
      "sh",
      input.counterFile,
      "old-branch",
    ],
  });
  return { value: r.stdout, errorName: "", errorMessage: "", notes: [] };
}
