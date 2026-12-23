// Visibility-query test workflow (next-slices 2026-12-23
// slice 4): one mock-answered job trap whose declared
// tokensEst is the run's recorded cost (absent tokensEst =
// unknown cost, never 0), then an optional counter+sleep
// exec so a driver can be SIGKILLed mid-run cross-shift.
import { exec, job } from "../../src/agentts";

export interface RunInput {
  /** Declared job cost; omit/null for an unknown-cost run. */
  tokensEst?: number | null;
  counterFile?: string;
  slowSec?: number;
  /** Exec-only run (direct adapter kill leg: no job trap). */
  skipJob?: boolean;
}

export interface ScoreInput {
  value: number;
}

export interface ScoreResult {
  score: number;
  label: string;
}

export interface RunResult {
  label: string;
}

export default function run(input: RunInput): RunResult {
  const r = input.skipJob
    ? { label: "exec-only" }
    : job<ScoreInput, ScoreResult>({
        spec: "score",
        input: { value: 7 },
        ...(typeof input.tokensEst === "number"
          ? { tokensEst: input.tokensEst }
          : {}),
      });
  if (input.counterFile) {
    exec({
      cmd: "sh",
      args: [
        "-c",
        'printf "slow\\n" >> "$1"; sleep "$2"; printf "after\\n" >> "$1"',
        "sh",
        input.counterFile,
        String(input.slowSec ?? 0),
      ],
    });
  }
  return { label: r.label };
}
