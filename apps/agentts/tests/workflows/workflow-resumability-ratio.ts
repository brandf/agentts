// resumability-ratio trap test workflow (sequence 2026-12-25be slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  resumabilityRatio,
  type ResumabilityRatioResult,
  type ResumabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ResumabilityRatioInput { mode: string; label: string }
export interface ResumabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ResumabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ResumabilityRatioInput,
): ResumabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(resumabilityRatio({ name: "main", op: "configure", resumabilityfigures: [910, 1000, 800] })));
    lines.push(describe(resumabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(resumabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(resumabilityRatio({ name: "main", op: "configure", resumabilityfigures: [910, 1000, 800] })));
    lines.push(attempt("bad-op", () => resumabilityRatio({ name: "main", op: "peek" } as unknown as ResumabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => resumabilityRatio({ name: "main", op: "configure", resumabilityfigures: [910, 1000, 800] })));
    lines.push(attempt("query-before-configure", () => resumabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-resumabilityfigures", () => resumabilityRatio({ name: "other", op: "configure", resumabilityfigures: [] } as unknown as ResumabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => resumabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ResumabilityRatioSpec)));
    lines.push(attempt("resumabilityfigures-on-query", () => resumabilityRatio({ name: "main", op: "query", resumabilityfigures: [910, 1000, 800], probe: 1 } as unknown as ResumabilityRatioSpec)));
    lines.push(attempt("secret-name", () => resumabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => resumabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ResumabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => resumabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ResumabilityRatioSpec)));
    lines.push(`clean ${describe(resumabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(resumabilityRatio({ name: "main", op: "configure", resumabilityfigures: [910, 1000, 800] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ResumabilityRatioSpec, ResumabilityRatioResult>("resumabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ResumabilityRatioSpec, ResumabilityRatioResult>("resumabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-resumabilityfigures", () =>
      trap<ResumabilityRatioSpec, ResumabilityRatioResult>("resumabilityRatio", { name: "other", op: "configure", resumabilityfigures: [] })));
    lines.push(`clean ${describe(resumabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(resumabilityRatio({ name: "main", op: "configure", resumabilityfigures: [910, 1000, 800] })));
    const g = gate({ question: "finish resumability-ratio?" });
    const status = resumabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
