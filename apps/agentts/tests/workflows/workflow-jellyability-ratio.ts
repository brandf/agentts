// jellyability-ratio trap test workflow (sequence 2026-12-25dg slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  jellyabilityRatio,
  type JellyabilityRatioResult,
  type JellyabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface JellyabilityRatioInput { mode: string; label: string }
export interface JellyabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: JellyabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: JellyabilityRatioInput,
): JellyabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(jellyabilityRatio({ name: "main", op: "configure", jellyabilityfigures: [560, 1000, 230] })));
    lines.push(describe(jellyabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(jellyabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(jellyabilityRatio({ name: "main", op: "configure", jellyabilityfigures: [560, 1000, 230] })));
    lines.push(attempt("bad-op", () => jellyabilityRatio({ name: "main", op: "peek" } as unknown as JellyabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => jellyabilityRatio({ name: "main", op: "configure", jellyabilityfigures: [560, 1000, 230] })));
    lines.push(attempt("query-before-configure", () => jellyabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-jellyabilityfigures", () => jellyabilityRatio({ name: "other", op: "configure", jellyabilityfigures: [] } as unknown as JellyabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => jellyabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as JellyabilityRatioSpec)));
    lines.push(attempt("jellyabilityfigures-on-query", () => jellyabilityRatio({ name: "main", op: "query", jellyabilityfigures: [560, 1000, 230], probe: 1 } as unknown as JellyabilityRatioSpec)));
    lines.push(attempt("secret-name", () => jellyabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => jellyabilityRatio({ name: "main", op: "status", password: "x" } as unknown as JellyabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => jellyabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as JellyabilityRatioSpec)));
    lines.push(`clean ${describe(jellyabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(jellyabilityRatio({ name: "main", op: "configure", jellyabilityfigures: [560, 1000, 230] })));
    lines.push(attempt("direct-garbage", () =>
      trap<JellyabilityRatioSpec, JellyabilityRatioResult>("jellyabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<JellyabilityRatioSpec, JellyabilityRatioResult>("jellyabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-jellyabilityfigures", () =>
      trap<JellyabilityRatioSpec, JellyabilityRatioResult>("jellyabilityRatio", { name: "other", op: "configure", jellyabilityfigures: [] })));
    lines.push(`clean ${describe(jellyabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(jellyabilityRatio({ name: "main", op: "configure", jellyabilityfigures: [560, 1000, 230] })));
    const g = gate({ question: "finish jellyability-ratio?" });
    const status = jellyabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
