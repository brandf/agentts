// freezability-ratio trap test workflow (sequence 2026-12-25da slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  freezabilityRatio,
  type FreezabilityRatioResult,
  type FreezabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FreezabilityRatioInput { mode: string; label: string }
export interface FreezabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FreezabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FreezabilityRatioInput,
): FreezabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(freezabilityRatio({ name: "main", op: "configure", freezabilityfigures: [640, 1000, 270] })));
    lines.push(describe(freezabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(freezabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(freezabilityRatio({ name: "main", op: "configure", freezabilityfigures: [640, 1000, 270] })));
    lines.push(attempt("bad-op", () => freezabilityRatio({ name: "main", op: "peek" } as unknown as FreezabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => freezabilityRatio({ name: "main", op: "configure", freezabilityfigures: [640, 1000, 270] })));
    lines.push(attempt("query-before-configure", () => freezabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-freezabilityfigures", () => freezabilityRatio({ name: "other", op: "configure", freezabilityfigures: [] } as unknown as FreezabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => freezabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FreezabilityRatioSpec)));
    lines.push(attempt("freezabilityfigures-on-query", () => freezabilityRatio({ name: "main", op: "query", freezabilityfigures: [640, 1000, 270], probe: 1 } as unknown as FreezabilityRatioSpec)));
    lines.push(attempt("secret-name", () => freezabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => freezabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FreezabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => freezabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FreezabilityRatioSpec)));
    lines.push(`clean ${describe(freezabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(freezabilityRatio({ name: "main", op: "configure", freezabilityfigures: [640, 1000, 270] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FreezabilityRatioSpec, FreezabilityRatioResult>("freezabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FreezabilityRatioSpec, FreezabilityRatioResult>("freezabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-freezabilityfigures", () =>
      trap<FreezabilityRatioSpec, FreezabilityRatioResult>("freezabilityRatio", { name: "other", op: "configure", freezabilityfigures: [] })));
    lines.push(`clean ${describe(freezabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(freezabilityRatio({ name: "main", op: "configure", freezabilityfigures: [640, 1000, 270] })));
    const g = gate({ question: "finish freezability-ratio?" });
    const status = freezabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
