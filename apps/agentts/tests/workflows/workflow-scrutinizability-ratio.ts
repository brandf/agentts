// scrutinizability-ratio trap test workflow (sequence 2026-12-25cp slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  scrutinizabilityRatio,
  type ScrutinizabilityRatioResult,
  type ScrutinizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ScrutinizabilityRatioInput { mode: string; label: string }
export interface ScrutinizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ScrutinizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ScrutinizabilityRatioInput,
): ScrutinizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(scrutinizabilityRatio({ name: "main", op: "configure", scrutinizabilityfigures: [670, 1000, 380] })));
    lines.push(describe(scrutinizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(scrutinizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(scrutinizabilityRatio({ name: "main", op: "configure", scrutinizabilityfigures: [670, 1000, 380] })));
    lines.push(attempt("bad-op", () => scrutinizabilityRatio({ name: "main", op: "peek" } as unknown as ScrutinizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => scrutinizabilityRatio({ name: "main", op: "configure", scrutinizabilityfigures: [670, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => scrutinizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-scrutinizabilityfigures", () => scrutinizabilityRatio({ name: "other", op: "configure", scrutinizabilityfigures: [] } as unknown as ScrutinizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => scrutinizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ScrutinizabilityRatioSpec)));
    lines.push(attempt("scrutinizabilityfigures-on-query", () => scrutinizabilityRatio({ name: "main", op: "query", scrutinizabilityfigures: [670, 1000, 380], probe: 1 } as unknown as ScrutinizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => scrutinizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => scrutinizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ScrutinizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => scrutinizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ScrutinizabilityRatioSpec)));
    lines.push(`clean ${describe(scrutinizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(scrutinizabilityRatio({ name: "main", op: "configure", scrutinizabilityfigures: [670, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ScrutinizabilityRatioSpec, ScrutinizabilityRatioResult>("scrutinizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ScrutinizabilityRatioSpec, ScrutinizabilityRatioResult>("scrutinizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-scrutinizabilityfigures", () =>
      trap<ScrutinizabilityRatioSpec, ScrutinizabilityRatioResult>("scrutinizabilityRatio", { name: "other", op: "configure", scrutinizabilityfigures: [] })));
    lines.push(`clean ${describe(scrutinizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(scrutinizabilityRatio({ name: "main", op: "configure", scrutinizabilityfigures: [670, 1000, 380] })));
    const g = gate({ question: "finish scrutinizability-ratio?" });
    const status = scrutinizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
