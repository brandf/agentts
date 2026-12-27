// lockability-ratio trap test workflow (sequence 2026-12-25bp slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  lockabilityRatio,
  type LockabilityRatioResult,
  type LockabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LockabilityRatioInput { mode: string; label: string }
export interface LockabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LockabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LockabilityRatioInput,
): LockabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lockabilityRatio({ name: "main", op: "configure", lockabilityfigures: [760, 1000, 520] })));
    lines.push(describe(lockabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(lockabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lockabilityRatio({ name: "main", op: "configure", lockabilityfigures: [760, 1000, 520] })));
    lines.push(attempt("bad-op", () => lockabilityRatio({ name: "main", op: "peek" } as unknown as LockabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => lockabilityRatio({ name: "main", op: "configure", lockabilityfigures: [760, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => lockabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-lockabilityfigures", () => lockabilityRatio({ name: "other", op: "configure", lockabilityfigures: [] } as unknown as LockabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => lockabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as LockabilityRatioSpec)));
    lines.push(attempt("lockabilityfigures-on-query", () => lockabilityRatio({ name: "main", op: "query", lockabilityfigures: [760, 1000, 520], probe: 1 } as unknown as LockabilityRatioSpec)));
    lines.push(attempt("secret-name", () => lockabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => lockabilityRatio({ name: "main", op: "status", password: "x" } as unknown as LockabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => lockabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as LockabilityRatioSpec)));
    lines.push(`clean ${describe(lockabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lockabilityRatio({ name: "main", op: "configure", lockabilityfigures: [760, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LockabilityRatioSpec, LockabilityRatioResult>("lockabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LockabilityRatioSpec, LockabilityRatioResult>("lockabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-lockabilityfigures", () =>
      trap<LockabilityRatioSpec, LockabilityRatioResult>("lockabilityRatio", { name: "other", op: "configure", lockabilityfigures: [] })));
    lines.push(`clean ${describe(lockabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lockabilityRatio({ name: "main", op: "configure", lockabilityfigures: [760, 1000, 520] })));
    const g = gate({ question: "finish lockability-ratio?" });
    const status = lockabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
