// loggability-ratio trap test workflow (sequence 2026-12-25cq slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  loggabilityRatio,
  type LoggabilityRatioResult,
  type LoggabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LoggabilityRatioInput { mode: string; label: string }
export interface LoggabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LoggabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LoggabilityRatioInput,
): LoggabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(loggabilityRatio({ name: "main", op: "configure", loggabilityfigures: [940, 1000, 700] })));
    lines.push(describe(loggabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(loggabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(loggabilityRatio({ name: "main", op: "configure", loggabilityfigures: [940, 1000, 700] })));
    lines.push(attempt("bad-op", () => loggabilityRatio({ name: "main", op: "peek" } as unknown as LoggabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => loggabilityRatio({ name: "main", op: "configure", loggabilityfigures: [940, 1000, 700] })));
    lines.push(attempt("query-before-configure", () => loggabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-loggabilityfigures", () => loggabilityRatio({ name: "other", op: "configure", loggabilityfigures: [] } as unknown as LoggabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => loggabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as LoggabilityRatioSpec)));
    lines.push(attempt("loggabilityfigures-on-query", () => loggabilityRatio({ name: "main", op: "query", loggabilityfigures: [940, 1000, 700], probe: 1 } as unknown as LoggabilityRatioSpec)));
    lines.push(attempt("secret-name", () => loggabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => loggabilityRatio({ name: "main", op: "status", password: "x" } as unknown as LoggabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => loggabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as LoggabilityRatioSpec)));
    lines.push(`clean ${describe(loggabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(loggabilityRatio({ name: "main", op: "configure", loggabilityfigures: [940, 1000, 700] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LoggabilityRatioSpec, LoggabilityRatioResult>("loggabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LoggabilityRatioSpec, LoggabilityRatioResult>("loggabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-loggabilityfigures", () =>
      trap<LoggabilityRatioSpec, LoggabilityRatioResult>("loggabilityRatio", { name: "other", op: "configure", loggabilityfigures: [] })));
    lines.push(`clean ${describe(loggabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(loggabilityRatio({ name: "main", op: "configure", loggabilityfigures: [940, 1000, 700] })));
    const g = gate({ question: "finish loggability-ratio?" });
    const status = loggabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
