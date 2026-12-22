// Trap-cache test workflow (cross-run trap result cache slice):
// one exec trap running a counter script — each REAL execution
// increments the counter file and prints the new count, so a
// cache hit is provable from outside: the stdout repeats the
// first count while the counter file does not move. The input
// steers the spec: label rides in args (a changed label is a
// changed key), cwd is the spec cwd (a changed cwd is a changed
// key), cache is the opt-in, exitCode forces a nonzero result.
import { exec } from "../../src/agentts";

export interface RunInput {
  counterFile: string;
  label: string;
  cwd?: string;
  cache?: boolean;
  exitCode?: number;
}

export interface RunResult {
  stdout: string;
  exitCode: number;
}

const SCRIPT =
  'f="$1"; n=$(cat "$f" 2>/dev/null || echo 0); n=$((n+1)); ' +
  'printf %s "$n" > "$f"; printf "count=%s label=%s\\n" "$n" "$2"; exit "$3"';

export default function run(input: RunInput): RunResult {
  const r = exec({
    cmd: "sh",
    args: ["-c", SCRIPT, "sh", input.counterFile, input.label, String(input.exitCode ?? 0)],
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...(input.cache !== undefined ? { cache: input.cache } : {}),
  });
  return { stdout: r.stdout, exitCode: r.exitCode };
}
