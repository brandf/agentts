// Trap timeouts test workflow (next-slices 2026-12-23 slice 3):
// per-trap schedule-to-start / start-to-close / heartbeat bounds.
//
// Modes (input.mode):
//   heartbeat-park — stream exec, heartbeatMs 900: attempt 1
//     appends "attempt1" then goes silent (sleep 5) — the
//     heartbeat miss parks the run held named, attempt answer
//     discarded; after inbox resume attempt 2 ticks progress
//     lines inside the bound and completes. Also carries
//     scheduleToStartMs 300, so a resume left queued too long
//     settles schedule-to-start instead (caught, named).
//   heartbeat-ok — stream exec ticking every ~150ms for
//     ~1.2s total under heartbeatMs 900: total runtime
//     exceeds the bound, no gap does — completes, no park.
//   start-to-close — exec sleep 5 under startToCloseMs 300:
//     killed at the bound, catchable TrapTimeout named.
//   hostile — bad timeouts (0 / negative / non-finite /
//     string / unknown option / empty / non-object / gate
//     trap / typed wrapper) refused named TrapTimeoutRefusal,
//     counter untouched, then a clean exec proves recovery.
//   decide — decide trap under generous bounds completes.
//   slow — append, sleep 3, append done (cross-shift driver
//     SIGKILL while a sibling run sits heartbeat-parked).
//   child — synchronous child run whose exec heartbeat-parks;
//     the parent holds, inbox resume on the parent resumes.
//   mock — exec echo hi + decide under bounds (mock leg).
declare function trap<Input, Output>(type: string, arg: unknown): Output;
import { decide, exec, run as runChild } from "../../src/agentts";
import type { ExecResult, ExecSpec, GateResult, GateSpec } from "../../src/agentts";
import type {
  TrapTimeoutChildInput,
  TrapTimeoutChildResult,
} from "./workflow-trap-timeouts-child";

export interface RunInput {
  mode: string;
  counterFile: string;
  label: string;
}
export interface DecideResult {
  choice: string;
  confidence: number;
}
export interface RunResult {
  value: string;
  caught: string;
}

interface CaughtTimeout {
  name?: string;
  kind?: string;
  message?: string;
}
function caughtName(e: unknown): string {
  const err = e as CaughtTimeout;
  return `${err?.name ?? "?"}:${err?.kind ?? "-"}:${err?.message ?? String(e)}`;
}

const PARK_SCRIPT =
  'if grep -q "^attempt1$" "$1" 2>/dev/null; then ' +
  'printf "%s\\n" "attempt2" >> "$1"; ' +
  'for i in 1 2 3 4; do echo "tick $i"; sleep 0.15; done; ' +
  'printf "%s\\n" "done" >> "$1"; echo finished; ' +
  'else printf "%s\\n" "attempt1" >> "$1"; sleep 5; printf "%s\\n" "late" >> "$1"; echo late; fi';

export default function run(input: RunInput): RunResult {
  if (input.mode === "heartbeat-park" || input.mode === "schedule-park") {
    try {
      const r = exec({
        cmd: "sh",
        args: ["-c", PARK_SCRIPT, "sh", input.counterFile],
        stream: true,
        // schedule-park carries the tight schedule bound the
        // schedule-to-start leg overruns on purpose; the plain
        // park leg's bound is generous so resume -> drive
        // process startup never trips it.
        timeouts: {
          heartbeatMs: 900,
          scheduleToStartMs: input.mode === "schedule-park" ? 300 : 60000,
          startToCloseMs: 20000,
        },
      });
      return { value: r.stdout.trim().split("\n").pop() ?? "", caught: "" };
    } catch (e) {
      return { value: "", caught: caughtName(e) };
    }
  }
  if (input.mode === "heartbeat-ok") {
    const r = exec({
      cmd: "sh",
      args: [
        "-c",
        'for i in 1 2 3 4 5 6 7 8; do echo "tick $i"; sleep 0.15; done; printf "%s\\n" "$2" >> "$1"; echo ok',
        "sh",
        input.counterFile,
        input.label,
      ],
      stream: true,
      timeouts: { heartbeatMs: 900, startToCloseMs: 20000 },
    });
    return { value: r.stdout.trim().split("\n").pop() ?? "", caught: "" };
  }
  if (input.mode === "start-to-close") {
    try {
      exec({
        cmd: "sh",
        args: ["-c", 'sleep 5; printf "%s\\n" "late" >> "$1"', "sh", input.counterFile],
        timeouts: { startToCloseMs: 300 },
      });
      return { value: "not-killed", caught: "" };
    } catch (e) {
      return { value: "", caught: caughtName(e) };
    }
  }
  if (input.mode === "hostile") {
    const notes: string[] = [];
    const bad: { label: string; arg: unknown }[] = [
      { label: "zero", arg: { cmd: "sh", args: ["-c", 'printf x >> "$1"', "sh", input.counterFile], timeouts: { heartbeatMs: 0 } } },
      { label: "negative", arg: { cmd: "sh", args: ["-c", 'printf x >> "$1"', "sh", input.counterFile], timeouts: { startToCloseMs: -5 } } },
      { label: "string", arg: { cmd: "sh", args: ["-c", 'printf x >> "$1"', "sh", input.counterFile], timeouts: { scheduleToStartMs: "5" } } },
      { label: "unknown-option", arg: { cmd: "sh", args: ["-c", 'printf x >> "$1"', "sh", input.counterFile], timeouts: { heartbeat: 5 } } },
      { label: "empty", arg: { cmd: "sh", args: ["-c", 'printf x >> "$1"', "sh", input.counterFile], timeouts: {} } },
      { label: "non-object", arg: { cmd: "sh", args: ["-c", 'printf x >> "$1"', "sh", input.counterFile], timeouts: "fast" } },
      { label: "over-cap", arg: { cmd: "sh", args: ["-c", 'printf x >> "$1"', "sh", input.counterFile], timeouts: { heartbeatMs: 99999999999 } } },
    ];
    for (const b of bad) {
      try {
        trap<ExecSpec, ExecResult>("exec", b.arg);
        notes.push(`${b.label}:NOT-REFUSED`);
      } catch (e) {
        notes.push(`${b.label}:${caughtName(e)}`);
      }
    }
    try {
      trap<GateSpec, GateResult>("gate", { question: "ok?", timeouts: { heartbeatMs: 100 } });
      notes.push("gate:NOT-REFUSED");
    } catch (e) {
      notes.push(`gate:${caughtName(e)}`);
    }
    try {
      exec({ cmd: "sh", args: ["-c", "true"], timeouts: { heartbeatMs: 0 } });
      notes.push("wrapper:NOT-REFUSED");
    } catch (e) {
      notes.push(`wrapper:${caughtName(e)}`);
    }
    try {
      exec({ cmd: "sh", args: ["-c", "true"], timeouts: { heartbeatMs: Number.POSITIVE_INFINITY } });
      notes.push("nonfinite:NOT-REFUSED");
    } catch (e) {
      notes.push(`nonfinite:${caughtName(e)}`);
    }
    const r = exec({
      cmd: "sh",
      args: ["-c", 'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"', "sh", input.counterFile, input.label],
      timeouts: { heartbeatMs: 5000, startToCloseMs: 5000, scheduleToStartMs: 60000 },
    });
    return { value: r.stdout, caught: notes.join(" | ") };
  }
  if (input.mode === "decide") {
    const d = decide<DecideResult>({
      question: "pick one",
      options: ["a", "b"],
      timeouts: { heartbeatMs: 60000, startToCloseMs: 60000, scheduleToStartMs: 60000 },
    });
    return { value: d.choice, caught: "" };
  }
  if (input.mode === "slow") {
    const r = exec({
      cmd: "sh",
      args: [
        "-c",
        'printf "%s\\n" "slow-start" >> "$1"; sleep 3; printf "%s\\n" "slow-done" >> "$1"; printf "%s" "$2"',
        "sh",
        input.counterFile,
        input.label,
      ],
    });
    return { value: r.stdout, caught: "" };
  }
  if (input.mode === "child") {
    const r = runChild<TrapTimeoutChildInput, TrapTimeoutChildResult>({
      workflow: "./workflow-trap-timeouts-child.ts",
      input: { counterFile: input.counterFile, label: input.label },
    });
    return { value: r.value, caught: "" };
  }
  // mock
  const r = exec({ cmd: "echo hi", timeouts: { heartbeatMs: 60000, startToCloseMs: 60000 } });
  const d = decide<DecideResult>({
    question: "pick one",
    options: ["a", "b"],
    timeouts: { startToCloseMs: 60000 },
  });
  return { value: `${r.stdout.trim()}:${d.choice}`, caught: "" };
}
