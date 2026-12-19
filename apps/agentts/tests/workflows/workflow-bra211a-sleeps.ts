// Fixture for BRA-211a §D (check-then-act): a workflow with TEN
// sequential sleep traps, so one drive takes ~60s on a real clock
// (direct adapter, D8_SLEEP_MS per sleep) and a cancel issued
// mid-drive lands between steps, not before the drive starts or
// after it ends. The window is sized by construction: the prior
// ten 500ms sleeps (~5s total) priced the cancel path at zero —
// under drive load the cancel CLI spawn alone exceeded the whole
// window and arrived after completion (rotation 71). 10 × 6s
// leaves ~54s after the first dispatch for the cancel to land.
// Without the per-step check in driveToCompletion the driver would
// run all ten sleeps and the journal would show ten
// trap-dispatches plus a lifecycle "completed"; with the check it
// stops at the next step boundary, so the journal shows fewer
// than ten dispatches and no "completed" lifecycle. The sleeps are
// real (direct adapter, --clock real): a virtual clock would jump
// them instantly and leave no window for the cancel to land in.
import { sleep } from "../../src/agentts";

// Named window bounds, mirrored in test-bra211a.ts §D8: total
// drive D8_STEPS × D8_SLEEP_MS must stay ≥60s so a loaded cancel
// spawn cannot outrun the whole drive.
export const D8_STEPS = 10;
export const D8_SLEEP_MS = 6_000;

export interface Bra211aSleepsOutput {
  slept: number;
}

export default function bra211aSleeps(): Bra211aSleepsOutput {
  let slept = 0;
  for (let i = 0; i < D8_STEPS; i++) {
    const r = sleep({ ms: D8_SLEEP_MS });
    slept += r.sleptMs;
  }
  return { slept };
}
