// observability-ratio trap test workflow (sequence 2026-12-25az slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  observabilityRatio,
  type ObservabilityRatioResult,
  type ObservabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ObservabilityRatioInput { mode: string; label: string }
export interface ObservabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ObservabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ObservabilityRatioInput,
): ObservabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(observabilityRatio({ name: "main", op: "configure", observabilityfigures: [890, 1000, 820] })));
    lines.push(describe(observabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(observabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(observabilityRatio({ name: "main", op: "configure", observabilityfigures: [890, 1000, 820] })));
    lines.push(attempt("bad-op", () => observabilityRatio({ name: "main", op: "peek" } as unknown as ObservabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => observabilityRatio({ name: "main", op: "configure", observabilityfigures: [890, 1000, 820] })));
    lines.push(attempt("query-before-configure", () => observabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-observabilityfigures", () => observabilityRatio({ name: "other", op: "configure", observabilityfigures: [] } as unknown as ObservabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => observabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ObservabilityRatioSpec)));
    lines.push(attempt("observabilityfigures-on-query", () => observabilityRatio({ name: "main", op: "query", observabilityfigures: [890, 1000, 820], probe: 1 } as unknown as ObservabilityRatioSpec)));
    lines.push(attempt("secret-name", () => observabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => observabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ObservabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => observabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ObservabilityRatioSpec)));
    lines.push(`clean ${describe(observabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(observabilityRatio({ name: "main", op: "configure", observabilityfigures: [890, 1000, 820] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ObservabilityRatioSpec, ObservabilityRatioResult>("observabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ObservabilityRatioSpec, ObservabilityRatioResult>("observabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-observabilityfigures", () =>
      trap<ObservabilityRatioSpec, ObservabilityRatioResult>("observabilityRatio", { name: "other", op: "configure", observabilityfigures: [] })));
    lines.push(`clean ${describe(observabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(observabilityRatio({ name: "main", op: "configure", observabilityfigures: [890, 1000, 820] })));
    const g = gate({ question: "finish observability-ratio?" });
    const status = observabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
