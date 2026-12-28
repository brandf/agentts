// summarizability-ratio trap test workflow (sequence 2026-12-25cs slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  summarizabilityRatio,
  type SummarizabilityRatioResult,
  type SummarizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SummarizabilityRatioInput { mode: string; label: string }
export interface SummarizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SummarizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SummarizabilityRatioInput,
): SummarizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(summarizabilityRatio({ name: "main", op: "configure", summarizabilityfigures: [730, 1000, 460] })));
    lines.push(describe(summarizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(summarizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(summarizabilityRatio({ name: "main", op: "configure", summarizabilityfigures: [730, 1000, 460] })));
    lines.push(attempt("bad-op", () => summarizabilityRatio({ name: "main", op: "peek" } as unknown as SummarizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => summarizabilityRatio({ name: "main", op: "configure", summarizabilityfigures: [730, 1000, 460] })));
    lines.push(attempt("query-before-configure", () => summarizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-summarizabilityfigures", () => summarizabilityRatio({ name: "other", op: "configure", summarizabilityfigures: [] } as unknown as SummarizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => summarizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SummarizabilityRatioSpec)));
    lines.push(attempt("summarizabilityfigures-on-query", () => summarizabilityRatio({ name: "main", op: "query", summarizabilityfigures: [730, 1000, 460], probe: 1 } as unknown as SummarizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => summarizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => summarizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SummarizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => summarizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SummarizabilityRatioSpec)));
    lines.push(`clean ${describe(summarizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(summarizabilityRatio({ name: "main", op: "configure", summarizabilityfigures: [730, 1000, 460] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SummarizabilityRatioSpec, SummarizabilityRatioResult>("summarizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SummarizabilityRatioSpec, SummarizabilityRatioResult>("summarizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-summarizabilityfigures", () =>
      trap<SummarizabilityRatioSpec, SummarizabilityRatioResult>("summarizabilityRatio", { name: "other", op: "configure", summarizabilityfigures: [] })));
    lines.push(`clean ${describe(summarizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(summarizabilityRatio({ name: "main", op: "configure", summarizabilityfigures: [730, 1000, 460] })));
    const g = gate({ question: "finish summarizability-ratio?" });
    const status = summarizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
