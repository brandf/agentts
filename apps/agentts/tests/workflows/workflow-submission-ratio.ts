// submission-ratio trap test workflow (sequence 2026-12-25au slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  submissionRatio,
  type SubmissionRatioResult,
  type SubmissionRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SubmissionRatioInput { mode: string; label: string }
export interface SubmissionRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SubmissionRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SubmissionRatioInput,
): SubmissionRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(submissionRatio({ name: "main", op: "configure", submissionfigures: [640, 1000, 480] })));
    lines.push(describe(submissionRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(submissionRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(submissionRatio({ name: "main", op: "configure", submissionfigures: [640, 1000, 480] })));
    lines.push(attempt("bad-op", () => submissionRatio({ name: "main", op: "peek" } as unknown as SubmissionRatioSpec)));
    lines.push(attempt("reconfigure", () => submissionRatio({ name: "main", op: "configure", submissionfigures: [640, 1000, 480] })));
    lines.push(attempt("query-before-configure", () => submissionRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-submissionfigures", () => submissionRatio({ name: "other", op: "configure", submissionfigures: [] } as unknown as SubmissionRatioSpec)));
    lines.push(attempt("bad-probe", () => submissionRatio({ name: "main", op: "query", probe: 0 } as unknown as SubmissionRatioSpec)));
    lines.push(attempt("submissionfigures-on-query", () => submissionRatio({ name: "main", op: "query", submissionfigures: [640, 1000, 480], probe: 1 } as unknown as SubmissionRatioSpec)));
    lines.push(attempt("secret-name", () => submissionRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => submissionRatio({ name: "main", op: "status", password: "x" } as unknown as SubmissionRatioSpec)));
    lines.push(attempt("unknown-field", () => submissionRatio({ name: "main", op: "status", retries: 3 } as unknown as SubmissionRatioSpec)));
    lines.push(`clean ${describe(submissionRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(submissionRatio({ name: "main", op: "configure", submissionfigures: [640, 1000, 480] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SubmissionRatioSpec, SubmissionRatioResult>("submissionRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SubmissionRatioSpec, SubmissionRatioResult>("submissionRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-submissionfigures", () =>
      trap<SubmissionRatioSpec, SubmissionRatioResult>("submissionRatio", { name: "other", op: "configure", submissionfigures: [] })));
    lines.push(`clean ${describe(submissionRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(submissionRatio({ name: "main", op: "configure", submissionfigures: [640, 1000, 480] })));
    const g = gate({ question: "finish submission-ratio?" });
    const status = submissionRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
