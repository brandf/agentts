// corroborability-ratio trap test workflow (sequence 2026-12-25co slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  corroborabilityRatio,
  type CorroborabilityRatioResult,
  type CorroborabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CorroborabilityRatioInput { mode: string; label: string }
export interface CorroborabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CorroborabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CorroborabilityRatioInput,
): CorroborabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(corroborabilityRatio({ name: "main", op: "configure", corroborabilityfigures: [760, 1000, 470] })));
    lines.push(describe(corroborabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(corroborabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(corroborabilityRatio({ name: "main", op: "configure", corroborabilityfigures: [760, 1000, 470] })));
    lines.push(attempt("bad-op", () => corroborabilityRatio({ name: "main", op: "peek" } as unknown as CorroborabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => corroborabilityRatio({ name: "main", op: "configure", corroborabilityfigures: [760, 1000, 470] })));
    lines.push(attempt("query-before-configure", () => corroborabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-corroborabilityfigures", () => corroborabilityRatio({ name: "other", op: "configure", corroborabilityfigures: [] } as unknown as CorroborabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => corroborabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CorroborabilityRatioSpec)));
    lines.push(attempt("corroborabilityfigures-on-query", () => corroborabilityRatio({ name: "main", op: "query", corroborabilityfigures: [760, 1000, 470], probe: 1 } as unknown as CorroborabilityRatioSpec)));
    lines.push(attempt("secret-name", () => corroborabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => corroborabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CorroborabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => corroborabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CorroborabilityRatioSpec)));
    lines.push(`clean ${describe(corroborabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(corroborabilityRatio({ name: "main", op: "configure", corroborabilityfigures: [760, 1000, 470] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CorroborabilityRatioSpec, CorroborabilityRatioResult>("corroborabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CorroborabilityRatioSpec, CorroborabilityRatioResult>("corroborabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-corroborabilityfigures", () =>
      trap<CorroborabilityRatioSpec, CorroborabilityRatioResult>("corroborabilityRatio", { name: "other", op: "configure", corroborabilityfigures: [] })));
    lines.push(`clean ${describe(corroborabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(corroborabilityRatio({ name: "main", op: "configure", corroborabilityfigures: [760, 1000, 470] })));
    const g = gate({ question: "finish corroborability-ratio?" });
    const status = corroborabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
