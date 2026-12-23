// Durable-timer test workflow (backlog slice 14): exec a
// counter marker, suspend in a sleep/cron timer, exec a
// second marker. The counter log proves from outside the
// journal that the wake happened exactly once across a
// driver kill + restart (before once, after once). Hostile
// modes feed garbage timer args: the trap must refuse named
// (TimerRefusal throw) and the after marker must never run.
import { cron, exec, sleep } from "../../src/agentts";

export interface RunInput {
  counterFile: string;
  mode: string;
  sleepMs?: number;
  at?: string;
}

export interface RunResult {
  mode: string;
  detail: string;
}

const SCRIPT =
  'f="$1"; n=$(cat "$f" 2>/dev/null || echo 0); n=$((n+1)); ' +
  'printf %s "$n" > "$f"; printf "%s\\n" "$2" >> "$f.log"; ' +
  'printf "count=%s\\n" "$n"';

function mark(counterFile: string, label: string): void {
  exec({ cmd: "sh", args: ["-c", SCRIPT, "sh", counterFile, label] });
}

export default function run(input: RunInput): RunResult {
  mark(input.counterFile, `${input.mode}-before`);
  let detail: string;
  if (input.mode === "sleep") {
    const r = sleep({ ms: input.sleepMs ?? 1000 });
    detail = `sleptMs=${r.sleptMs}`;
  } else if (input.mode === "cron") {
    const r = cron({ at: input.at ?? "" });
    detail = `scheduled=${r.scheduled}`;
  } else if (input.mode === "bad-sleep") {
    const r = sleep({ ms: -5 });
    detail = `sleptMs=${r.sleptMs}`;
  } else if (input.mode === "huge-sleep") {
    const r = sleep({ ms: 1e15 });
    detail = `sleptMs=${r.sleptMs}`;
  } else if (input.mode === "bad-cron") {
    const r = cron({ at: "not-a-date" });
    detail = `scheduled=${r.scheduled}`;
  } else {
    throw new Error(`unknown mode ${input.mode}`);
  }
  mark(input.counterFile, `${input.mode}-after`);
  return { mode: input.mode, detail };
}
