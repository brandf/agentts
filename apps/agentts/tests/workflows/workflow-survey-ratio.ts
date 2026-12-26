// survey-ratio trap test workflow (sequence 2026-12-25av slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  surveyRatio,
  type SurveyRatioResult,
  type SurveyRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SurveyRatioInput { mode: string; label: string }
export interface SurveyRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SurveyRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SurveyRatioInput,
): SurveyRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(surveyRatio({ name: "main", op: "configure", surveyfigures: [290, 1000, 190] })));
    lines.push(describe(surveyRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(surveyRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(surveyRatio({ name: "main", op: "configure", surveyfigures: [290, 1000, 190] })));
    lines.push(attempt("bad-op", () => surveyRatio({ name: "main", op: "peek" } as unknown as SurveyRatioSpec)));
    lines.push(attempt("reconfigure", () => surveyRatio({ name: "main", op: "configure", surveyfigures: [290, 1000, 190] })));
    lines.push(attempt("query-before-configure", () => surveyRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-surveyfigures", () => surveyRatio({ name: "other", op: "configure", surveyfigures: [] } as unknown as SurveyRatioSpec)));
    lines.push(attempt("bad-probe", () => surveyRatio({ name: "main", op: "query", probe: 0 } as unknown as SurveyRatioSpec)));
    lines.push(attempt("surveyfigures-on-query", () => surveyRatio({ name: "main", op: "query", surveyfigures: [290, 1000, 190], probe: 1 } as unknown as SurveyRatioSpec)));
    lines.push(attempt("secret-name", () => surveyRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => surveyRatio({ name: "main", op: "status", password: "x" } as unknown as SurveyRatioSpec)));
    lines.push(attempt("unknown-field", () => surveyRatio({ name: "main", op: "status", retries: 3 } as unknown as SurveyRatioSpec)));
    lines.push(`clean ${describe(surveyRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(surveyRatio({ name: "main", op: "configure", surveyfigures: [290, 1000, 190] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SurveyRatioSpec, SurveyRatioResult>("surveyRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SurveyRatioSpec, SurveyRatioResult>("surveyRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-surveyfigures", () =>
      trap<SurveyRatioSpec, SurveyRatioResult>("surveyRatio", { name: "other", op: "configure", surveyfigures: [] })));
    lines.push(`clean ${describe(surveyRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(surveyRatio({ name: "main", op: "configure", surveyfigures: [290, 1000, 190] })));
    const g = gate({ question: "finish survey-ratio?" });
    const status = surveyRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
