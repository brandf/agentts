// Streaming trap output test workflow (backlog slice 15).
// Modes:
//  - "exec": a stream:true exec printing stdout+stderr lines
//    with sleeps between them (live progress provable: a
//    subscriber sees line 1 before the trap settles), ending
//    with a partial line (no trailing newline). Result carries
//    the exact terminal stdout/stderr/exitCode.
//  - "exec-batch": the same command without stream — terminal
//    result must be byte-identical, zero progress events.
//  - "exec-flood": stream:true exec printing 600 lines (over
//    the 512 per-trap cap) + one 5000-char line (over the
//    line cap) — dropped/truncated named, terminal exact.
//  - "job": a stream:true job (direct worker fixture streams
//    agentts-progress protocol lines + plain stderr).
//  - "exec-fail": stream:true exec exiting 3 after printing —
//    progress still journaled, terminal exitCode 3 exact.
//  - "counter": stream:true exec appending to a counter file
//    and printing lines with sleeps — the kill/restart leg
//    (driver SIGKILLed mid-stream, progress survives,
//    re-drive completes, seq monotonic).
import { exec, gate, job } from "../../src/agentts";

export interface RunInput {
  mode: string;
  counterFile?: string;
}

export interface StreamJobInput {
  n: number;
}
export interface StreamJobResult {
  value: string;
}
export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  jobValue: string;
}

const SLOW_SCRIPT =
  'printf "line-one\\n"; printf "err-one\\n" >&2; sleep 1; ' +
  'printf "line-two\\n"; sleep 1; printf "partial-tail"';

export default function run(input: RunInput): RunResult {
  if (input.mode === "job") {
    const v = job<StreamJobInput, StreamJobResult>({
      spec: "stream-echo",
      input: { n: 7 },
      stream: true,
    });
    return { stdout: "", stderr: "", exitCode: 0, jobValue: v.value };
  }
  if (input.mode === "exec-flood") {
    const r = exec({
      cmd: "sh",
      args: [
        "-c",
        'printf "%s\\n" "$(printf "x%.0s" $(seq 1 5000))"; ' +
          'i=1; while [ $i -le 600 ]; do printf "flood-%s\\n" "$i"; i=$((i+1)); done',
      ],
      stream: true,
    });
    return { stdout: r.stdout, stderr: r.stderr ?? "", exitCode: r.exitCode, jobValue: "" };
  }
  if (input.mode === "exec-fail") {
    const r = exec({
      cmd: "sh",
      args: ["-c", 'printf "before-fail\\n"; printf "fail-err\\n" >&2; exit 3'],
      stream: true,
    });
    return { stdout: r.stdout, stderr: r.stderr ?? "", exitCode: r.exitCode, jobValue: "" };
  }
  if (input.mode === "counter") {
    const f = input.counterFile ?? "";
    const r = exec({
      cmd: "sh",
      args: [
        "-c",
        'printf "run\\n" >> "$1"; printf "tick-one\\n"; sleep 2; printf "tick-two\\n"; sleep 2; printf "tick-done\\n"',
        "sh",
        f,
      ],
      stream: true,
    });
    return { stdout: r.stdout, stderr: r.stderr ?? "", exitCode: r.exitCode, jobValue: "" };
  }
  if (input.mode === "hostile-stream") {
    const r = exec({ cmd: "sh", args: ["-c", "printf hi"], stream: "yes" as never });
    return { stdout: r.stdout, stderr: "", exitCode: r.exitCode, jobValue: "" };
  }
  if (input.mode === "hostile-gate-stream") {
    gate({ question: "proceed?", stream: true } as never);
    return { stdout: "", stderr: "", exitCode: 0, jobValue: "" };
  }
  const r = exec({
    cmd: "sh",
    args: ["-c", SLOW_SCRIPT],
    ...(input.mode === "exec" ? { stream: true } : {}),
  });
  return { stdout: r.stdout, stderr: r.stderr ?? "", exitCode: r.exitCode, jobValue: "" };
}
