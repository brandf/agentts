// highlightability-ratio trap test workflow (sequence 2026-12-25bm slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  highlightabilityRatio,
  type HighlightabilityRatioResult,
  type HighlightabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HighlightabilityRatioInput { mode: string; label: string }
export interface HighlightabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HighlightabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HighlightabilityRatioInput,
): HighlightabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(highlightabilityRatio({ name: "main", op: "configure", highlightabilityfigures: [740, 1000, 510] })));
    lines.push(describe(highlightabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(highlightabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(highlightabilityRatio({ name: "main", op: "configure", highlightabilityfigures: [740, 1000, 510] })));
    lines.push(attempt("bad-op", () => highlightabilityRatio({ name: "main", op: "peek" } as unknown as HighlightabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => highlightabilityRatio({ name: "main", op: "configure", highlightabilityfigures: [740, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => highlightabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-highlightabilityfigures", () => highlightabilityRatio({ name: "other", op: "configure", highlightabilityfigures: [] } as unknown as HighlightabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => highlightabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as HighlightabilityRatioSpec)));
    lines.push(attempt("highlightabilityfigures-on-query", () => highlightabilityRatio({ name: "main", op: "query", highlightabilityfigures: [740, 1000, 510], probe: 1 } as unknown as HighlightabilityRatioSpec)));
    lines.push(attempt("secret-name", () => highlightabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => highlightabilityRatio({ name: "main", op: "status", password: "x" } as unknown as HighlightabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => highlightabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as HighlightabilityRatioSpec)));
    lines.push(`clean ${describe(highlightabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(highlightabilityRatio({ name: "main", op: "configure", highlightabilityfigures: [740, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HighlightabilityRatioSpec, HighlightabilityRatioResult>("highlightabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HighlightabilityRatioSpec, HighlightabilityRatioResult>("highlightabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-highlightabilityfigures", () =>
      trap<HighlightabilityRatioSpec, HighlightabilityRatioResult>("highlightabilityRatio", { name: "other", op: "configure", highlightabilityfigures: [] })));
    lines.push(`clean ${describe(highlightabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(highlightabilityRatio({ name: "main", op: "configure", highlightabilityfigures: [740, 1000, 510] })));
    const g = gate({ question: "finish highlightability-ratio?" });
    const status = highlightabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
