// completeness-score trap test workflow (PM 2026-12-25l slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  completenessScore,
  type CompletenessScoreResult,
  type CompletenessScoreSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CompletenessScoreInput { mode: string; label: string }
export interface CompletenessScoreOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CompletenessScoreResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CompletenessScoreInput,
): CompletenessScoreOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(completenessScore({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    lines.push(describe(completenessScore({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(completenessScore({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(completenessScore({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    lines.push(attempt("bad-op", () => completenessScore({ name: "main", op: "peek" } as unknown as CompletenessScoreSpec)));
    lines.push(attempt("reconfigure", () => completenessScore({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    lines.push(attempt("query-before-configure", () => completenessScore({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstlabels", () => completenessScore({ name: "other", op: "configure", firstlabels: [1], secondlabels: [1, 1, 1, 2, 3, 3] } as unknown as CompletenessScoreSpec)));
    lines.push(attempt("bad-secondlabels", () => completenessScore({ name: "other", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1] } as unknown as CompletenessScoreSpec)));
    lines.push(attempt("bad-probe", () => completenessScore({ name: "main", op: "query", probe: 0 } as unknown as CompletenessScoreSpec)));
    lines.push(attempt("firstlabels-on-query", () => completenessScore({ name: "main", op: "query", firstlabels: [1, 1, 2, 2, 3, 3], probe: 1 } as unknown as CompletenessScoreSpec)));
    lines.push(attempt("secret-name", () => completenessScore({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => completenessScore({ name: "main", op: "status", password: "x" } as unknown as CompletenessScoreSpec)));
    lines.push(attempt("unknown-field", () => completenessScore({ name: "main", op: "status", retries: 3 } as unknown as CompletenessScoreSpec)));
    lines.push(`clean ${describe(completenessScore({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(completenessScore({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CompletenessScoreSpec, CompletenessScoreResult>("completenessScore", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CompletenessScoreSpec, CompletenessScoreResult>("completenessScore", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-secondlabels", () =>
      trap<CompletenessScoreSpec, CompletenessScoreResult>("completenessScore", { name: "other", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1] })));
    lines.push(`clean ${describe(completenessScore({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(completenessScore({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    const g = gate({ question: "finish completeness-score?" });
    const status = completenessScore({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
