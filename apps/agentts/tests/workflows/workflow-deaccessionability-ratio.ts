// deaccessionability-ratio trap test workflow (sequence 2026-12-25cv slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deaccessionabilityRatio,
  type DeaccessionabilityRatioResult,
  type DeaccessionabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeaccessionabilityRatioInput { mode: string; label: string }
export interface DeaccessionabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeaccessionabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeaccessionabilityRatioInput,
): DeaccessionabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deaccessionabilityRatio({ name: "main", op: "configure", deaccessionabilityfigures: [530, 1000, 210] })));
    lines.push(describe(deaccessionabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(deaccessionabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deaccessionabilityRatio({ name: "main", op: "configure", deaccessionabilityfigures: [530, 1000, 210] })));
    lines.push(attempt("bad-op", () => deaccessionabilityRatio({ name: "main", op: "peek" } as unknown as DeaccessionabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => deaccessionabilityRatio({ name: "main", op: "configure", deaccessionabilityfigures: [530, 1000, 210] })));
    lines.push(attempt("query-before-configure", () => deaccessionabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-deaccessionabilityfigures", () => deaccessionabilityRatio({ name: "other", op: "configure", deaccessionabilityfigures: [] } as unknown as DeaccessionabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => deaccessionabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DeaccessionabilityRatioSpec)));
    lines.push(attempt("deaccessionabilityfigures-on-query", () => deaccessionabilityRatio({ name: "main", op: "query", deaccessionabilityfigures: [530, 1000, 210], probe: 1 } as unknown as DeaccessionabilityRatioSpec)));
    lines.push(attempt("secret-name", () => deaccessionabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deaccessionabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DeaccessionabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => deaccessionabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DeaccessionabilityRatioSpec)));
    lines.push(`clean ${describe(deaccessionabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deaccessionabilityRatio({ name: "main", op: "configure", deaccessionabilityfigures: [530, 1000, 210] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeaccessionabilityRatioSpec, DeaccessionabilityRatioResult>("deaccessionabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeaccessionabilityRatioSpec, DeaccessionabilityRatioResult>("deaccessionabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-deaccessionabilityfigures", () =>
      trap<DeaccessionabilityRatioSpec, DeaccessionabilityRatioResult>("deaccessionabilityRatio", { name: "other", op: "configure", deaccessionabilityfigures: [] })));
    lines.push(`clean ${describe(deaccessionabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deaccessionabilityRatio({ name: "main", op: "configure", deaccessionabilityfigures: [530, 1000, 210] })));
    const g = gate({ question: "finish deaccessionability-ratio?" });
    const status = deaccessionabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
