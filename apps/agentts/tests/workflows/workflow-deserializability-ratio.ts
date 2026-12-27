// deserializability-ratio trap test workflow (sequence 2026-12-25bt slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deserializabilityRatio,
  type DeserializabilityRatioResult,
  type DeserializabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeserializabilityRatioInput { mode: string; label: string }
export interface DeserializabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeserializabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeserializabilityRatioInput,
): DeserializabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deserializabilityRatio({ name: "main", op: "configure", deserializabilityfigures: [850, 1000, 520] })));
    lines.push(describe(deserializabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(deserializabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deserializabilityRatio({ name: "main", op: "configure", deserializabilityfigures: [850, 1000, 520] })));
    lines.push(attempt("bad-op", () => deserializabilityRatio({ name: "main", op: "peek" } as unknown as DeserializabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => deserializabilityRatio({ name: "main", op: "configure", deserializabilityfigures: [850, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => deserializabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-deserializabilityfigures", () => deserializabilityRatio({ name: "other", op: "configure", deserializabilityfigures: [] } as unknown as DeserializabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => deserializabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DeserializabilityRatioSpec)));
    lines.push(attempt("deserializabilityfigures-on-query", () => deserializabilityRatio({ name: "main", op: "query", deserializabilityfigures: [850, 1000, 520], probe: 1 } as unknown as DeserializabilityRatioSpec)));
    lines.push(attempt("secret-name", () => deserializabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deserializabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DeserializabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => deserializabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DeserializabilityRatioSpec)));
    lines.push(`clean ${describe(deserializabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deserializabilityRatio({ name: "main", op: "configure", deserializabilityfigures: [850, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeserializabilityRatioSpec, DeserializabilityRatioResult>("deserializabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeserializabilityRatioSpec, DeserializabilityRatioResult>("deserializabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-deserializabilityfigures", () =>
      trap<DeserializabilityRatioSpec, DeserializabilityRatioResult>("deserializabilityRatio", { name: "other", op: "configure", deserializabilityfigures: [] })));
    lines.push(`clean ${describe(deserializabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deserializabilityRatio({ name: "main", op: "configure", deserializabilityfigures: [850, 1000, 520] })));
    const g = gate({ question: "finish deserializability-ratio?" });
    const status = deserializabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
