// insurability-ratio trap test workflow (sequence 2026-12-25cf slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  insurabilityRatio,
  type InsurabilityRatioResult,
  type InsurabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InsurabilityRatioInput { mode: string; label: string }
export interface InsurabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InsurabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InsurabilityRatioInput,
): InsurabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(insurabilityRatio({ name: "main", op: "configure", insurabilityfigures: [850, 1000, 610] })));
    lines.push(describe(insurabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(insurabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(insurabilityRatio({ name: "main", op: "configure", insurabilityfigures: [850, 1000, 610] })));
    lines.push(attempt("bad-op", () => insurabilityRatio({ name: "main", op: "peek" } as unknown as InsurabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => insurabilityRatio({ name: "main", op: "configure", insurabilityfigures: [850, 1000, 610] })));
    lines.push(attempt("query-before-configure", () => insurabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-insurabilityfigures", () => insurabilityRatio({ name: "other", op: "configure", insurabilityfigures: [] } as unknown as InsurabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => insurabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as InsurabilityRatioSpec)));
    lines.push(attempt("insurabilityfigures-on-query", () => insurabilityRatio({ name: "main", op: "query", insurabilityfigures: [850, 1000, 610], probe: 1 } as unknown as InsurabilityRatioSpec)));
    lines.push(attempt("secret-name", () => insurabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => insurabilityRatio({ name: "main", op: "status", password: "x" } as unknown as InsurabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => insurabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as InsurabilityRatioSpec)));
    lines.push(`clean ${describe(insurabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(insurabilityRatio({ name: "main", op: "configure", insurabilityfigures: [850, 1000, 610] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InsurabilityRatioSpec, InsurabilityRatioResult>("insurabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InsurabilityRatioSpec, InsurabilityRatioResult>("insurabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-insurabilityfigures", () =>
      trap<InsurabilityRatioSpec, InsurabilityRatioResult>("insurabilityRatio", { name: "other", op: "configure", insurabilityfigures: [] })));
    lines.push(`clean ${describe(insurabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(insurabilityRatio({ name: "main", op: "configure", insurabilityfigures: [850, 1000, 610] })));
    const g = gate({ question: "finish insurability-ratio?" });
    const status = insurabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
