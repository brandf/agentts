// Feedback trap test workflow (PM 2026-12-23c slice 6).
// Modes: roundtrip/mock (parks for feedback give), scale
// (custom 0-10 scale), garbage (parks, queued garbage answer
// caught named), hostile (battery of refused specs caught
// by name), direct-hostile (direct trap() garbage caught),
// kill (feedback, then slow exec — SIGKILL cross-shift leg:
// the journaled feedback must not re-journal).
import {
  exec,
  feedback,
  type FeedbackResult,
  type FeedbackSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FeedbackInput {
  mode: string;
  label: string;
}
export interface FeedbackOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { rating?: number };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.rating ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: FeedbackResult): string {
  return `rating=${r.rating}:comment=${r.comment}:by=${r.by}:scale=${r.minRating}-${r.maxRating}:hash=${r.outputHash.slice(0, 12)}`;
}

export default function run(input: FeedbackInput): FeedbackOut {
  const lines: string[] = [];
  if (input.mode === "roundtrip" || input.mode === "mock") {
    const r = feedback({
      output: `RAW-OUTPUT-TEXT the answer for ${input.label}.`,
      prompt: "How good is this answer?",
    });
    return { value: `${input.mode}:${describe(r)}`, lines };
  }
  if (input.mode === "scale") {
    const r = feedback({
      output: "Scaled output.",
      minRating: 0,
      maxRating: 10,
    });
    return { value: `scale:${describe(r)}`, lines };
  }
  if (input.mode === "garbage") {
    lines.push(attempt("garbage-answer", () =>
      feedback({ output: "Garbage-answered output." })));
    return { value: "garbage-done", lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("empty-output", () =>
      feedback({ output: "" })));
    lines.push(attempt("bad-scale-equal", () =>
      feedback({ output: "O.", minRating: 5, maxRating: 5 })));
    lines.push(attempt("bad-scale-negative", () =>
      feedback({ output: "O.", minRating: -1, maxRating: 5 })));
    lines.push(attempt("bad-scale-float", () =>
      feedback({ output: "O.", minRating: 0.5, maxRating: 5 })));
    lines.push(attempt("secret-field", () =>
      feedback({ output: "O.", apiKey: "x" } as unknown as FeedbackSpec)));
    lines.push(attempt("unknown-field", () =>
      feedback({ output: "O.", required: true } as unknown as FeedbackSpec)));
    lines.push(attempt("oversize-prompt", () =>
      feedback({ output: "O.", prompt: "x".repeat(1025) })));
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<FeedbackSpec, FeedbackResult>("feedback", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FeedbackSpec, FeedbackResult>("feedback", {
        output: "O.", password: "x",
      })));
    lines.push(attempt("direct-bad-scale", () =>
      trap<FeedbackSpec, FeedbackResult>("feedback", {
        output: "O.", minRating: 9, maxRating: 1,
      })));
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const r = feedback({ output: "Feedback before the kill." });
    const slow = exec({
      cmd: "sh",
      args: ["-c", "sleep 8; printf slow-done"],
    });
    return { value: `kill:${describe(r)}:${slow.stdout}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
