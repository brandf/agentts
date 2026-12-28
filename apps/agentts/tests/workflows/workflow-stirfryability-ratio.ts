// stirfryability-ratio trap test workflow (sequence 2026-12-25de slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  stirfryabilityRatio,
  type StirfryabilityRatioResult,
  type StirfryabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StirfryabilityRatioInput { mode: string; label: string }
export interface StirfryabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: StirfryabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: StirfryabilityRatioInput,
): StirfryabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(stirfryabilityRatio({ name: "main", op: "configure", stirfryabilityfigures: [850, 1000, 470] })));
    lines.push(describe(stirfryabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(stirfryabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(stirfryabilityRatio({ name: "main", op: "configure", stirfryabilityfigures: [850, 1000, 470] })));
    lines.push(attempt("bad-op", () => stirfryabilityRatio({ name: "main", op: "peek" } as unknown as StirfryabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => stirfryabilityRatio({ name: "main", op: "configure", stirfryabilityfigures: [850, 1000, 470] })));
    lines.push(attempt("query-before-configure", () => stirfryabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-stirfryabilityfigures", () => stirfryabilityRatio({ name: "other", op: "configure", stirfryabilityfigures: [] } as unknown as StirfryabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => stirfryabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as StirfryabilityRatioSpec)));
    lines.push(attempt("stirfryabilityfigures-on-query", () => stirfryabilityRatio({ name: "main", op: "query", stirfryabilityfigures: [850, 1000, 470], probe: 1 } as unknown as StirfryabilityRatioSpec)));
    lines.push(attempt("secret-name", () => stirfryabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => stirfryabilityRatio({ name: "main", op: "status", password: "x" } as unknown as StirfryabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => stirfryabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as StirfryabilityRatioSpec)));
    lines.push(`clean ${describe(stirfryabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(stirfryabilityRatio({ name: "main", op: "configure", stirfryabilityfigures: [850, 1000, 470] })));
    lines.push(attempt("direct-garbage", () =>
      trap<StirfryabilityRatioSpec, StirfryabilityRatioResult>("stirfryabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StirfryabilityRatioSpec, StirfryabilityRatioResult>("stirfryabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-stirfryabilityfigures", () =>
      trap<StirfryabilityRatioSpec, StirfryabilityRatioResult>("stirfryabilityRatio", { name: "other", op: "configure", stirfryabilityfigures: [] })));
    lines.push(`clean ${describe(stirfryabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(stirfryabilityRatio({ name: "main", op: "configure", stirfryabilityfigures: [850, 1000, 470] })));
    const g = gate({ question: "finish stirfryability-ratio?" });
    const status = stirfryabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
