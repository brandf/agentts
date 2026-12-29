// freezedryability-ratio trap test workflow (sequence 2026-12-25dh slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  freezedryabilityRatio,
  type FreezedryabilityRatioResult,
  type FreezedryabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FreezedryabilityRatioInput { mode: string; label: string }
export interface FreezedryabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FreezedryabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FreezedryabilityRatioInput,
): FreezedryabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(freezedryabilityRatio({ name: "main", op: "configure", freezedryabilityfigures: [610, 1000, 280] })));
    lines.push(describe(freezedryabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(freezedryabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(freezedryabilityRatio({ name: "main", op: "configure", freezedryabilityfigures: [610, 1000, 280] })));
    lines.push(attempt("bad-op", () => freezedryabilityRatio({ name: "main", op: "peek" } as unknown as FreezedryabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => freezedryabilityRatio({ name: "main", op: "configure", freezedryabilityfigures: [610, 1000, 280] })));
    lines.push(attempt("query-before-configure", () => freezedryabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-freezedryabilityfigures", () => freezedryabilityRatio({ name: "other", op: "configure", freezedryabilityfigures: [] } as unknown as FreezedryabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => freezedryabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FreezedryabilityRatioSpec)));
    lines.push(attempt("freezedryabilityfigures-on-query", () => freezedryabilityRatio({ name: "main", op: "query", freezedryabilityfigures: [610, 1000, 280], probe: 1 } as unknown as FreezedryabilityRatioSpec)));
    lines.push(attempt("secret-name", () => freezedryabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => freezedryabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FreezedryabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => freezedryabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FreezedryabilityRatioSpec)));
    lines.push(`clean ${describe(freezedryabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(freezedryabilityRatio({ name: "main", op: "configure", freezedryabilityfigures: [610, 1000, 280] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FreezedryabilityRatioSpec, FreezedryabilityRatioResult>("freezedryabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FreezedryabilityRatioSpec, FreezedryabilityRatioResult>("freezedryabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-freezedryabilityfigures", () =>
      trap<FreezedryabilityRatioSpec, FreezedryabilityRatioResult>("freezedryabilityRatio", { name: "other", op: "configure", freezedryabilityfigures: [] })));
    lines.push(`clean ${describe(freezedryabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(freezedryabilityRatio({ name: "main", op: "configure", freezedryabilityfigures: [610, 1000, 280] })));
    const g = gate({ question: "finish freezedryability-ratio?" });
    const status = freezedryabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
