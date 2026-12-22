// Cost-budget test workflow (run-level cost budget slice): a
// steered sequence of job traps (declared tokensEst, mock-answered
// spec "score") and exec traps (counter file + sleep, direct
// adapter), so token parks, wall parks, and "the refused trap did
// not dispatch" are all provable from outside the journal.
import { exec, job } from "../../src/agentts";

export interface CostStep {
  kind: string;
  tokensEst?: number;
  sleepSec?: number;
  counterFile?: string;
}

export interface RunInput {
  steps: CostStep[];
}

export interface ScoreInput {
  value: number;
}

export interface ScoreResult {
  score: number;
  label: string;
}

export interface RunResult {
  done: number;
  scores: number[];
}

const SCRIPT =
  'f="$1"; n=$(cat "$f" 2>/dev/null || echo 0); n=$((n+1)); ' +
  'printf %s "$n" > "$f"; sleep "$2"; printf "count=%s\\n" "$n"';

export default function run(input: RunInput): RunResult {
  const scores: number[] = [];
  let done = 0;
  for (const step of input.steps) {
    if (step.kind === "job") {
      const r = job<ScoreInput, ScoreResult>({
        spec: "score",
        input: { value: 7 },
        ...(step.tokensEst !== undefined ? { tokensEst: step.tokensEst } : {}),
      });
      scores.push(r.score);
    } else {
      exec({
        cmd: "sh",
        args: ["-c", SCRIPT, "sh", step.counterFile ?? "", String(step.sleepSec ?? 0)],
      });
    }
    done++;
  }
  return { done, scores };
}
