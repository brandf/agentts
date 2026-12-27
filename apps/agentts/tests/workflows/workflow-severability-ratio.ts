// severability-ratio trap test workflow (sequence 2026-12-25cc slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  severabilityRatio,
  type SeverabilityRatioResult,
  type SeverabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SeverabilityRatioInput { mode: string; label: string }
export interface SeverabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SeverabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SeverabilityRatioInput,
): SeverabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(severabilityRatio({ name: "main", op: "configure", severabilityfigures: [780, 1000, 460] })));
    lines.push(describe(severabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(severabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(severabilityRatio({ name: "main", op: "configure", severabilityfigures: [780, 1000, 460] })));
    lines.push(attempt("bad-op", () => severabilityRatio({ name: "main", op: "peek" } as unknown as SeverabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => severabilityRatio({ name: "main", op: "configure", severabilityfigures: [780, 1000, 460] })));
    lines.push(attempt("query-before-configure", () => severabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-severabilityfigures", () => severabilityRatio({ name: "other", op: "configure", severabilityfigures: [] } as unknown as SeverabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => severabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SeverabilityRatioSpec)));
    lines.push(attempt("severabilityfigures-on-query", () => severabilityRatio({ name: "main", op: "query", severabilityfigures: [780, 1000, 460], probe: 1 } as unknown as SeverabilityRatioSpec)));
    lines.push(attempt("secret-name", () => severabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => severabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SeverabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => severabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SeverabilityRatioSpec)));
    lines.push(`clean ${describe(severabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(severabilityRatio({ name: "main", op: "configure", severabilityfigures: [780, 1000, 460] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SeverabilityRatioSpec, SeverabilityRatioResult>("severabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SeverabilityRatioSpec, SeverabilityRatioResult>("severabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-severabilityfigures", () =>
      trap<SeverabilityRatioSpec, SeverabilityRatioResult>("severabilityRatio", { name: "other", op: "configure", severabilityfigures: [] })));
    lines.push(`clean ${describe(severabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(severabilityRatio({ name: "main", op: "configure", severabilityfigures: [780, 1000, 460] })));
    const g = gate({ question: "finish severability-ratio?" });
    const status = severabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
