// freezeability-ratio trap test workflow (sequence 2026-12-25di slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  freezeabilityRatio,
  type FreezeabilityRatioResult,
  type FreezeabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FreezeabilityRatioInput { mode: string; label: string }
export interface FreezeabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FreezeabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FreezeabilityRatioInput,
): FreezeabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(freezeabilityRatio({ name: "main", op: "configure", freezeabilityfigures: [720, 1000, 430] })));
    lines.push(describe(freezeabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(freezeabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(freezeabilityRatio({ name: "main", op: "configure", freezeabilityfigures: [720, 1000, 430] })));
    lines.push(attempt("bad-op", () => freezeabilityRatio({ name: "main", op: "peek" } as unknown as FreezeabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => freezeabilityRatio({ name: "main", op: "configure", freezeabilityfigures: [720, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => freezeabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-freezeabilityfigures", () => freezeabilityRatio({ name: "other", op: "configure", freezeabilityfigures: [] } as unknown as FreezeabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => freezeabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FreezeabilityRatioSpec)));
    lines.push(attempt("freezeabilityfigures-on-query", () => freezeabilityRatio({ name: "main", op: "query", freezeabilityfigures: [720, 1000, 430], probe: 1 } as unknown as FreezeabilityRatioSpec)));
    lines.push(attempt("secret-name", () => freezeabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => freezeabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FreezeabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => freezeabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FreezeabilityRatioSpec)));
    lines.push(`clean ${describe(freezeabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(freezeabilityRatio({ name: "main", op: "configure", freezeabilityfigures: [720, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FreezeabilityRatioSpec, FreezeabilityRatioResult>("freezeabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FreezeabilityRatioSpec, FreezeabilityRatioResult>("freezeabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-freezeabilityfigures", () =>
      trap<FreezeabilityRatioSpec, FreezeabilityRatioResult>("freezeabilityRatio", { name: "other", op: "configure", freezeabilityfigures: [] })));
    lines.push(`clean ${describe(freezeabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(freezeabilityRatio({ name: "main", op: "configure", freezeabilityfigures: [720, 1000, 430] })));
    const g = gate({ question: "finish freezeability-ratio?" });
    const status = freezeabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
