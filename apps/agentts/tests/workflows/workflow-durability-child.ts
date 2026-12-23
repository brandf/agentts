// Durability modes child fixture (next-slices 2026-12-23
// slice 6): one exec append so a detached child's inherited
// mode is observable on its queue entry after it drives.
import { exec } from "../../src/agentts";

export interface DurabilityChildInput {
  counterFile: string;
  label: string;
}
export interface DurabilityChildResult {
  value: string;
}

export default function run(input: DurabilityChildInput): DurabilityChildResult {
  const r = exec({
    cmd: "sh",
    args: ["-c", 'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"', "sh", input.counterFile, input.label],
  });
  return { value: r.stdout };
}
