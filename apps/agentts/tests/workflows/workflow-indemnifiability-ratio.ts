// indemnifiability-ratio trap test workflow (sequence 2026-12-25cc slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  indemnifiabilityRatio,
  type IndemnifiabilityRatioResult,
  type IndemnifiabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface IndemnifiabilityRatioInput { mode: string; label: string }
export interface IndemnifiabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: IndemnifiabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: IndemnifiabilityRatioInput,
): IndemnifiabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(indemnifiabilityRatio({ name: "main", op: "configure", indemnifiabilityfigures: [670, 1000, 390] })));
    lines.push(describe(indemnifiabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(indemnifiabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(indemnifiabilityRatio({ name: "main", op: "configure", indemnifiabilityfigures: [670, 1000, 390] })));
    lines.push(attempt("bad-op", () => indemnifiabilityRatio({ name: "main", op: "peek" } as unknown as IndemnifiabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => indemnifiabilityRatio({ name: "main", op: "configure", indemnifiabilityfigures: [670, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => indemnifiabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-indemnifiabilityfigures", () => indemnifiabilityRatio({ name: "other", op: "configure", indemnifiabilityfigures: [] } as unknown as IndemnifiabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => indemnifiabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as IndemnifiabilityRatioSpec)));
    lines.push(attempt("indemnifiabilityfigures-on-query", () => indemnifiabilityRatio({ name: "main", op: "query", indemnifiabilityfigures: [670, 1000, 390], probe: 1 } as unknown as IndemnifiabilityRatioSpec)));
    lines.push(attempt("secret-name", () => indemnifiabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => indemnifiabilityRatio({ name: "main", op: "status", password: "x" } as unknown as IndemnifiabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => indemnifiabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as IndemnifiabilityRatioSpec)));
    lines.push(`clean ${describe(indemnifiabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(indemnifiabilityRatio({ name: "main", op: "configure", indemnifiabilityfigures: [670, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<IndemnifiabilityRatioSpec, IndemnifiabilityRatioResult>("indemnifiabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<IndemnifiabilityRatioSpec, IndemnifiabilityRatioResult>("indemnifiabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-indemnifiabilityfigures", () =>
      trap<IndemnifiabilityRatioSpec, IndemnifiabilityRatioResult>("indemnifiabilityRatio", { name: "other", op: "configure", indemnifiabilityfigures: [] })));
    lines.push(`clean ${describe(indemnifiabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(indemnifiabilityRatio({ name: "main", op: "configure", indemnifiabilityfigures: [670, 1000, 390] })));
    const g = gate({ question: "finish indemnifiability-ratio?" });
    const status = indemnifiabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
