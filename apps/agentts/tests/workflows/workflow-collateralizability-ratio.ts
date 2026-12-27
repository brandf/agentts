// collateralizability-ratio trap test workflow (sequence 2026-12-25cf slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  collateralizabilityRatio,
  type CollateralizabilityRatioResult,
  type CollateralizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CollateralizabilityRatioInput { mode: string; label: string }
export interface CollateralizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CollateralizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CollateralizabilityRatioInput,
): CollateralizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(collateralizabilityRatio({ name: "main", op: "configure", collateralizabilityfigures: [640, 1000, 290] })));
    lines.push(describe(collateralizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(collateralizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(collateralizabilityRatio({ name: "main", op: "configure", collateralizabilityfigures: [640, 1000, 290] })));
    lines.push(attempt("bad-op", () => collateralizabilityRatio({ name: "main", op: "peek" } as unknown as CollateralizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => collateralizabilityRatio({ name: "main", op: "configure", collateralizabilityfigures: [640, 1000, 290] })));
    lines.push(attempt("query-before-configure", () => collateralizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-collateralizabilityfigures", () => collateralizabilityRatio({ name: "other", op: "configure", collateralizabilityfigures: [] } as unknown as CollateralizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => collateralizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CollateralizabilityRatioSpec)));
    lines.push(attempt("collateralizabilityfigures-on-query", () => collateralizabilityRatio({ name: "main", op: "query", collateralizabilityfigures: [640, 1000, 290], probe: 1 } as unknown as CollateralizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => collateralizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => collateralizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CollateralizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => collateralizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CollateralizabilityRatioSpec)));
    lines.push(`clean ${describe(collateralizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(collateralizabilityRatio({ name: "main", op: "configure", collateralizabilityfigures: [640, 1000, 290] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CollateralizabilityRatioSpec, CollateralizabilityRatioResult>("collateralizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CollateralizabilityRatioSpec, CollateralizabilityRatioResult>("collateralizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-collateralizabilityfigures", () =>
      trap<CollateralizabilityRatioSpec, CollateralizabilityRatioResult>("collateralizabilityRatio", { name: "other", op: "configure", collateralizabilityfigures: [] })));
    lines.push(`clean ${describe(collateralizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(collateralizabilityRatio({ name: "main", op: "configure", collateralizabilityfigures: [640, 1000, 290] })));
    const g = gate({ question: "finish collateralizability-ratio?" });
    const status = collateralizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
