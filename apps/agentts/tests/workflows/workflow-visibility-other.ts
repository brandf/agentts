// Visibility-query test workflow B (next-slices 2026-12-23
// slice 4): a second workflow basename so the --workflow
// filter has something to exclude. Same recorded-cost shape
// as workflow-visibility-query.ts.
import { job } from "../../src/agentts";

export interface RunInput {
  tokensEst?: number | null;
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
  const r = job<ScoreInput, ScoreResult>({
    spec: "score",
    input: { value: 7 },
    ...(typeof input.tokensEst === "number"
      ? { tokensEst: input.tokensEst }
      : {}),
  });
  return { label: r.label };
}
