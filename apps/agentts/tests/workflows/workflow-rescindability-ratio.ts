// rescindability-ratio trap test workflow (sequence 2026-12-25ci slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rescindabilityRatio,
  type RescindabilityRatioResult,
  type RescindabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RescindabilityRatioInput { mode: string; label: string }
export interface RescindabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RescindabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RescindabilityRatioInput,
): RescindabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rescindabilityRatio({ name: "main", op: "configure", rescindabilityfigures: [570, 1000, 210] })));
    lines.push(describe(rescindabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(rescindabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rescindabilityRatio({ name: "main", op: "configure", rescindabilityfigures: [570, 1000, 210] })));
    lines.push(attempt("bad-op", () => rescindabilityRatio({ name: "main", op: "peek" } as unknown as RescindabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => rescindabilityRatio({ name: "main", op: "configure", rescindabilityfigures: [570, 1000, 210] })));
    lines.push(attempt("query-before-configure", () => rescindabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rescindabilityfigures", () => rescindabilityRatio({ name: "other", op: "configure", rescindabilityfigures: [] } as unknown as RescindabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => rescindabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RescindabilityRatioSpec)));
    lines.push(attempt("rescindabilityfigures-on-query", () => rescindabilityRatio({ name: "main", op: "query", rescindabilityfigures: [570, 1000, 210], probe: 1 } as unknown as RescindabilityRatioSpec)));
    lines.push(attempt("secret-name", () => rescindabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rescindabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RescindabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => rescindabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RescindabilityRatioSpec)));
    lines.push(`clean ${describe(rescindabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rescindabilityRatio({ name: "main", op: "configure", rescindabilityfigures: [570, 1000, 210] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RescindabilityRatioSpec, RescindabilityRatioResult>("rescindabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RescindabilityRatioSpec, RescindabilityRatioResult>("rescindabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rescindabilityfigures", () =>
      trap<RescindabilityRatioSpec, RescindabilityRatioResult>("rescindabilityRatio", { name: "other", op: "configure", rescindabilityfigures: [] })));
    lines.push(`clean ${describe(rescindabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rescindabilityRatio({ name: "main", op: "configure", rescindabilityfigures: [570, 1000, 210] })));
    const g = gate({ question: "finish rescindability-ratio?" });
    const status = rescindabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
