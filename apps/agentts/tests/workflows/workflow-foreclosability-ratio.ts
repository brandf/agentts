// foreclosability-ratio trap test workflow (sequence 2026-12-25cd slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  foreclosabilityRatio,
  type ForeclosabilityRatioResult,
  type ForeclosabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ForeclosabilityRatioInput { mode: string; label: string }
export interface ForeclosabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ForeclosabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ForeclosabilityRatioInput,
): ForeclosabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(foreclosabilityRatio({ name: "main", op: "configure", foreclosabilityfigures: [780, 1000, 450] })));
    lines.push(describe(foreclosabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(foreclosabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(foreclosabilityRatio({ name: "main", op: "configure", foreclosabilityfigures: [780, 1000, 450] })));
    lines.push(attempt("bad-op", () => foreclosabilityRatio({ name: "main", op: "peek" } as unknown as ForeclosabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => foreclosabilityRatio({ name: "main", op: "configure", foreclosabilityfigures: [780, 1000, 450] })));
    lines.push(attempt("query-before-configure", () => foreclosabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-foreclosabilityfigures", () => foreclosabilityRatio({ name: "other", op: "configure", foreclosabilityfigures: [] } as unknown as ForeclosabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => foreclosabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ForeclosabilityRatioSpec)));
    lines.push(attempt("foreclosabilityfigures-on-query", () => foreclosabilityRatio({ name: "main", op: "query", foreclosabilityfigures: [780, 1000, 450], probe: 1 } as unknown as ForeclosabilityRatioSpec)));
    lines.push(attempt("secret-name", () => foreclosabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => foreclosabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ForeclosabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => foreclosabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ForeclosabilityRatioSpec)));
    lines.push(`clean ${describe(foreclosabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(foreclosabilityRatio({ name: "main", op: "configure", foreclosabilityfigures: [780, 1000, 450] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ForeclosabilityRatioSpec, ForeclosabilityRatioResult>("foreclosabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ForeclosabilityRatioSpec, ForeclosabilityRatioResult>("foreclosabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-foreclosabilityfigures", () =>
      trap<ForeclosabilityRatioSpec, ForeclosabilityRatioResult>("foreclosabilityRatio", { name: "other", op: "configure", foreclosabilityfigures: [] })));
    lines.push(`clean ${describe(foreclosabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(foreclosabilityRatio({ name: "main", op: "configure", foreclosabilityfigures: [780, 1000, 450] })));
    const g = gate({ question: "finish foreclosability-ratio?" });
    const status = foreclosabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
