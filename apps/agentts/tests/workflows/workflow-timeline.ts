// Plain-words run timeline test workflow (backlog slice 21).
// Modes:
//  - "story": exec, a failing exec caught and recovered,
//    artifact put, saga step, patched branch, search-label
//    upsert, human gate, final exec — one run whose timeline
//    must name every step in plain words.
//  - "fail": one exec, then throw — timeline of a failed run
//    is a successful read naming the failure.
//  - "slow": append label, sleep 3 inside the exec, append
//    done — the SIGKILL cross-shift leg (timeline read
//    mid-flight and after restart).
//  - "mock-pure": no traps — mock adapter leg.
declare function trap<I, O>(type: string, arg: unknown): O;
import {
  exec,
  gate,
  patched,
  putArtifact,
  saga,
  upsertSearchAttributes,
} from "../../src/agentts";

export interface TimelineInput {
  mode: string;
  counterFile: string;
  label: string;
}

export interface Report {
  title: string;
  score: number;
}

export interface TimelineResult {
  value: string;
  errorName: string;
  errorMessage: string;
}

function append(counterFile: string, label: string): string {
  const r = exec({
    cmd: "sh",
    args: ["-c", 'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"', "sh", counterFile, label],
  });
  return r.stdout;
}

export default function run(input: TimelineInput): TimelineResult {
  const out: TimelineResult = { value: "", errorName: "", errorMessage: "" };
  try {
    if (input.mode === "story") {
      append(input.counterFile, "first");
      try {
        const bad = exec({ cmd: "sh", args: ["-c", "echo boom-from-step >&2; exit 3"] });
        if (bad.exitCode !== 0) throw new Error(`step exited ${bad.exitCode}`);
        out.value = "unreached";
      } catch {
        append(input.counterFile, "recovered");
      }
      putArtifact<Report>({ name: "timeline-report", value: { title: input.label, score: 7 } });
      saga("checkout", (s) => {
        s.step({
          name: "reserve",
          do: () => append(input.counterFile, "reserved"),
          compensate: () => append(input.counterFile, "unreserved"),
        });
      });
      const branch = patched("timeline-branch") ? "new" : "old";
      upsertSearchAttributes({ phase: "story" });
      gate({ question: `proceed ${input.label}?`, options: ["yes", "no"] });
      append(input.counterFile, "last");
      out.value = `story-${branch}`;
      return out;
    }
    if (input.mode === "fail") {
      append(input.counterFile, "before-fail");
      throw new Error("timeline-fail-boom");
    }
    if (input.mode === "slow") {
      const r = exec({
        cmd: "sh",
        args: [
          "-c",
          'printf "%s\\n" "$2" >> "$1"; sleep 3; printf "%s\\n" "done" >> "$1"; printf "%s" "$2"',
          "sh",
          input.counterFile,
          input.label,
        ],
      });
      out.value = r.stdout;
      return out;
    }
    if (input.mode === "mock-pure") {
      out.value = input.label;
      return out;
    }
    throw new Error(`unknown mode ${input.mode}`);
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    out.errorName = rec.name ?? "Error";
    out.errorMessage = rec.message ?? String(e);
    if (input.mode === "fail") throw e;
    return out;
  }
}
