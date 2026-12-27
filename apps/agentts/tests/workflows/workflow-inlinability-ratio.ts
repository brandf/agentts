// inlinability-ratio trap test workflow (sequence 2026-12-25bw slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  inlinabilityRatio,
  type InlinabilityRatioResult,
  type InlinabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InlinabilityRatioInput { mode: string; label: string }
export interface InlinabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InlinabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InlinabilityRatioInput,
): InlinabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(inlinabilityRatio({ name: "main", op: "configure", inlinabilityfigures: [640, 1000, 350] })));
    lines.push(describe(inlinabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(inlinabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(inlinabilityRatio({ name: "main", op: "configure", inlinabilityfigures: [640, 1000, 350] })));
    lines.push(attempt("bad-op", () => inlinabilityRatio({ name: "main", op: "peek" } as unknown as InlinabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => inlinabilityRatio({ name: "main", op: "configure", inlinabilityfigures: [640, 1000, 350] })));
    lines.push(attempt("query-before-configure", () => inlinabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-inlinabilityfigures", () => inlinabilityRatio({ name: "other", op: "configure", inlinabilityfigures: [] } as unknown as InlinabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => inlinabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as InlinabilityRatioSpec)));
    lines.push(attempt("inlinabilityfigures-on-query", () => inlinabilityRatio({ name: "main", op: "query", inlinabilityfigures: [640, 1000, 350], probe: 1 } as unknown as InlinabilityRatioSpec)));
    lines.push(attempt("secret-name", () => inlinabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => inlinabilityRatio({ name: "main", op: "status", password: "x" } as unknown as InlinabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => inlinabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as InlinabilityRatioSpec)));
    lines.push(`clean ${describe(inlinabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(inlinabilityRatio({ name: "main", op: "configure", inlinabilityfigures: [640, 1000, 350] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InlinabilityRatioSpec, InlinabilityRatioResult>("inlinabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InlinabilityRatioSpec, InlinabilityRatioResult>("inlinabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-inlinabilityfigures", () =>
      trap<InlinabilityRatioSpec, InlinabilityRatioResult>("inlinabilityRatio", { name: "other", op: "configure", inlinabilityfigures: [] })));
    lines.push(`clean ${describe(inlinabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(inlinabilityRatio({ name: "main", op: "configure", inlinabilityfigures: [640, 1000, 350] })));
    const g = gate({ question: "finish inlinability-ratio?" });
    const status = inlinabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
