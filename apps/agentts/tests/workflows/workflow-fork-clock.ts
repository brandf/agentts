// Fork-from-trap clock fixture: sleep (trap 0), clock (trap 1),
// cron (trap 2), decide (trap 3), clock (trap 4). Forking at the
// decide (ordinal 3) replays sleep+clock+cron from recorded answers;
// the final clock trap dispatches fresh and must read the source's
// boundary time (2027-01-01T01:00:00Z — the cron target), proving
// the host reconstructed the per-run clock from the replayed traps
// instead of restarting it at the initial virtual time.

import { cron, decide, sleep } from "../../src/agentts";

declare function trap<Input, Output>(type: string, arg: unknown): unknown;

interface ClockInput {}
interface ClockResult {
  now: string;
  nowMs: number;
}
export interface ForkClockDecision {
  choice: string;
  confidence: number;
}
export interface ForkClockResult {
  choice: string;
  beforeMs: number;
  afterMs: number;
}

export default function run(): ForkClockResult {
  sleep({ ms: 60_000 });
  const before = trap<ClockInput, ClockResult>("clock", {}) as ClockResult;
  cron({ at: "2027-01-01T01:00:00.000Z" });
  const d = decide<ForkClockDecision>({
    question: "revise or keep the draft?",
    options: ["revise", "keep"],
  });
  const after = trap<ClockInput, ClockResult>("clock", {}) as ClockResult;
  return { choice: d.choice, beforeMs: before.nowMs, afterMs: after.nowMs };
}
