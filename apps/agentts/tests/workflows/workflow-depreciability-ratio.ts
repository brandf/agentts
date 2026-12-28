// depreciability-ratio trap test workflow (sequence 2026-12-25cm slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  depreciabilityRatio,
  type DepreciabilityRatioResult,
  type DepreciabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DepreciabilityRatioInput { mode: string; label: string }
export interface DepreciabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DepreciabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DepreciabilityRatioInput,
): DepreciabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(depreciabilityRatio({ name: "main", op: "configure", depreciabilityfigures: [730, 1000, 450] })));
    lines.push(describe(depreciabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(depreciabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(depreciabilityRatio({ name: "main", op: "configure", depreciabilityfigures: [730, 1000, 450] })));
    lines.push(attempt("bad-op", () => depreciabilityRatio({ name: "main", op: "peek" } as unknown as DepreciabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => depreciabilityRatio({ name: "main", op: "configure", depreciabilityfigures: [730, 1000, 450] })));
    lines.push(attempt("query-before-configure", () => depreciabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-depreciabilityfigures", () => depreciabilityRatio({ name: "other", op: "configure", depreciabilityfigures: [] } as unknown as DepreciabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => depreciabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DepreciabilityRatioSpec)));
    lines.push(attempt("depreciabilityfigures-on-query", () => depreciabilityRatio({ name: "main", op: "query", depreciabilityfigures: [730, 1000, 450], probe: 1 } as unknown as DepreciabilityRatioSpec)));
    lines.push(attempt("secret-name", () => depreciabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => depreciabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DepreciabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => depreciabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DepreciabilityRatioSpec)));
    lines.push(`clean ${describe(depreciabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(depreciabilityRatio({ name: "main", op: "configure", depreciabilityfigures: [730, 1000, 450] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DepreciabilityRatioSpec, DepreciabilityRatioResult>("depreciabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DepreciabilityRatioSpec, DepreciabilityRatioResult>("depreciabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-depreciabilityfigures", () =>
      trap<DepreciabilityRatioSpec, DepreciabilityRatioResult>("depreciabilityRatio", { name: "other", op: "configure", depreciabilityfigures: [] })));
    lines.push(`clean ${describe(depreciabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(depreciabilityRatio({ name: "main", op: "configure", depreciabilityfigures: [730, 1000, 450] })));
    const g = gate({ question: "finish depreciability-ratio?" });
    const status = depreciabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
