// weedingability-ratio trap test workflow (sequence 2026-12-25cw slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  weedingabilityRatio,
  type WeedingabilityRatioResult,
  type WeedingabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WeedingabilityRatioInput { mode: string; label: string }
export interface WeedingabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WeedingabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WeedingabilityRatioInput,
): WeedingabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(weedingabilityRatio({ name: "main", op: "configure", weedingabilityfigures: [570, 1000, 240] })));
    lines.push(describe(weedingabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(weedingabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(weedingabilityRatio({ name: "main", op: "configure", weedingabilityfigures: [570, 1000, 240] })));
    lines.push(attempt("bad-op", () => weedingabilityRatio({ name: "main", op: "peek" } as unknown as WeedingabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => weedingabilityRatio({ name: "main", op: "configure", weedingabilityfigures: [570, 1000, 240] })));
    lines.push(attempt("query-before-configure", () => weedingabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-weedingabilityfigures", () => weedingabilityRatio({ name: "other", op: "configure", weedingabilityfigures: [] } as unknown as WeedingabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => weedingabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as WeedingabilityRatioSpec)));
    lines.push(attempt("weedingabilityfigures-on-query", () => weedingabilityRatio({ name: "main", op: "query", weedingabilityfigures: [570, 1000, 240], probe: 1 } as unknown as WeedingabilityRatioSpec)));
    lines.push(attempt("secret-name", () => weedingabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => weedingabilityRatio({ name: "main", op: "status", password: "x" } as unknown as WeedingabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => weedingabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as WeedingabilityRatioSpec)));
    lines.push(`clean ${describe(weedingabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(weedingabilityRatio({ name: "main", op: "configure", weedingabilityfigures: [570, 1000, 240] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WeedingabilityRatioSpec, WeedingabilityRatioResult>("weedingabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WeedingabilityRatioSpec, WeedingabilityRatioResult>("weedingabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-weedingabilityfigures", () =>
      trap<WeedingabilityRatioSpec, WeedingabilityRatioResult>("weedingabilityRatio", { name: "other", op: "configure", weedingabilityfigures: [] })));
    lines.push(`clean ${describe(weedingabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(weedingabilityRatio({ name: "main", op: "configure", weedingabilityfigures: [570, 1000, 240] })));
    const g = gate({ question: "finish weedingability-ratio?" });
    const status = weedingabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
