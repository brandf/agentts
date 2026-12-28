// assessability-ratio trap test workflow (sequence 2026-12-25cn slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  assessabilityRatio,
  type AssessabilityRatioResult,
  type AssessabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AssessabilityRatioInput { mode: string; label: string }
export interface AssessabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AssessabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AssessabilityRatioInput,
): AssessabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(assessabilityRatio({ name: "main", op: "configure", assessabilityfigures: [660, 1000, 380] })));
    lines.push(describe(assessabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(assessabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(assessabilityRatio({ name: "main", op: "configure", assessabilityfigures: [660, 1000, 380] })));
    lines.push(attempt("bad-op", () => assessabilityRatio({ name: "main", op: "peek" } as unknown as AssessabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => assessabilityRatio({ name: "main", op: "configure", assessabilityfigures: [660, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => assessabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-assessabilityfigures", () => assessabilityRatio({ name: "other", op: "configure", assessabilityfigures: [] } as unknown as AssessabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => assessabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AssessabilityRatioSpec)));
    lines.push(attempt("assessabilityfigures-on-query", () => assessabilityRatio({ name: "main", op: "query", assessabilityfigures: [660, 1000, 380], probe: 1 } as unknown as AssessabilityRatioSpec)));
    lines.push(attempt("secret-name", () => assessabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => assessabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AssessabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => assessabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AssessabilityRatioSpec)));
    lines.push(`clean ${describe(assessabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(assessabilityRatio({ name: "main", op: "configure", assessabilityfigures: [660, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AssessabilityRatioSpec, AssessabilityRatioResult>("assessabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AssessabilityRatioSpec, AssessabilityRatioResult>("assessabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-assessabilityfigures", () =>
      trap<AssessabilityRatioSpec, AssessabilityRatioResult>("assessabilityRatio", { name: "other", op: "configure", assessabilityfigures: [] })));
    lines.push(`clean ${describe(assessabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(assessabilityRatio({ name: "main", op: "configure", assessabilityfigures: [660, 1000, 380] })));
    const g = gate({ question: "finish assessability-ratio?" });
    const status = assessabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
