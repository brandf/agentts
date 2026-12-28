// airfryability-ratio trap test workflow (sequence 2026-12-25de slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  airfryabilityRatio,
  type AirfryabilityRatioResult,
  type AirfryabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AirfryabilityRatioInput { mode: string; label: string }
export interface AirfryabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AirfryabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AirfryabilityRatioInput,
): AirfryabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(airfryabilityRatio({ name: "main", op: "configure", airfryabilityfigures: [690, 1000, 320] })));
    lines.push(describe(airfryabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(airfryabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(airfryabilityRatio({ name: "main", op: "configure", airfryabilityfigures: [690, 1000, 320] })));
    lines.push(attempt("bad-op", () => airfryabilityRatio({ name: "main", op: "peek" } as unknown as AirfryabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => airfryabilityRatio({ name: "main", op: "configure", airfryabilityfigures: [690, 1000, 320] })));
    lines.push(attempt("query-before-configure", () => airfryabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-airfryabilityfigures", () => airfryabilityRatio({ name: "other", op: "configure", airfryabilityfigures: [] } as unknown as AirfryabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => airfryabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AirfryabilityRatioSpec)));
    lines.push(attempt("airfryabilityfigures-on-query", () => airfryabilityRatio({ name: "main", op: "query", airfryabilityfigures: [690, 1000, 320], probe: 1 } as unknown as AirfryabilityRatioSpec)));
    lines.push(attempt("secret-name", () => airfryabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => airfryabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AirfryabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => airfryabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AirfryabilityRatioSpec)));
    lines.push(`clean ${describe(airfryabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(airfryabilityRatio({ name: "main", op: "configure", airfryabilityfigures: [690, 1000, 320] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AirfryabilityRatioSpec, AirfryabilityRatioResult>("airfryabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AirfryabilityRatioSpec, AirfryabilityRatioResult>("airfryabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-airfryabilityfigures", () =>
      trap<AirfryabilityRatioSpec, AirfryabilityRatioResult>("airfryabilityRatio", { name: "other", op: "configure", airfryabilityfigures: [] })));
    lines.push(`clean ${describe(airfryabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(airfryabilityRatio({ name: "main", op: "configure", airfryabilityfigures: [690, 1000, 320] })));
    const g = gate({ question: "finish airfryability-ratio?" });
    const status = airfryabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
