// Fixture for BRA-211a §D (check-then-act): a workflow with TEN
// sequential sleep traps, so one drive takes ~5s on a real clock
// (direct adapter, 500ms per sleep) and a cancel issued mid-drive
// is guaranteed to land between steps, not before the drive starts
// or after it ends. Without the per-step check in
// driveToCompletion the driver would run all ten sleeps and the
// journal would show ten trap-dispatches plus a lifecycle
// "completed"; with the check it stops at the next step boundary,
// so the journal shows fewer than ten dispatches and no
// "completed" lifecycle. The sleeps are real (direct adapter,
// --clock real): a virtual clock would jump them instantly and
// leave no window for the cancel to land in.
import { sleep } from "../../src/agentts";

export interface Bra211aSleepsOutput {
  slept: number;
}

export default function bra211aSleeps(): Bra211aSleepsOutput {
  let slept = 0;
  for (let i = 0; i < 10; i++) {
    const r = sleep({ ms: 500 });
    slept += r.sleptMs;
  }
  return { slept };
}
