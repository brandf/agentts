// saltability-ratio trap test workflow (sequence 2026-12-25dg slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  saltabilityRatio,
  type SaltabilityRatioResult,
  type SaltabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SaltabilityRatioInput { mode: string; label: string }
export interface SaltabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SaltabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SaltabilityRatioInput,
): SaltabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(saltabilityRatio({ name: "main", op: "configure", saltabilityfigures: [880, 1000, 540] })));
    lines.push(describe(saltabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(saltabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(saltabilityRatio({ name: "main", op: "configure", saltabilityfigures: [880, 1000, 540] })));
    lines.push(attempt("bad-op", () => saltabilityRatio({ name: "main", op: "peek" } as unknown as SaltabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => saltabilityRatio({ name: "main", op: "configure", saltabilityfigures: [880, 1000, 540] })));
    lines.push(attempt("query-before-configure", () => saltabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-saltabilityfigures", () => saltabilityRatio({ name: "other", op: "configure", saltabilityfigures: [] } as unknown as SaltabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => saltabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SaltabilityRatioSpec)));
    lines.push(attempt("saltabilityfigures-on-query", () => saltabilityRatio({ name: "main", op: "query", saltabilityfigures: [880, 1000, 540], probe: 1 } as unknown as SaltabilityRatioSpec)));
    lines.push(attempt("secret-name", () => saltabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => saltabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SaltabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => saltabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SaltabilityRatioSpec)));
    lines.push(`clean ${describe(saltabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(saltabilityRatio({ name: "main", op: "configure", saltabilityfigures: [880, 1000, 540] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SaltabilityRatioSpec, SaltabilityRatioResult>("saltabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SaltabilityRatioSpec, SaltabilityRatioResult>("saltabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-saltabilityfigures", () =>
      trap<SaltabilityRatioSpec, SaltabilityRatioResult>("saltabilityRatio", { name: "other", op: "configure", saltabilityfigures: [] })));
    lines.push(`clean ${describe(saltabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(saltabilityRatio({ name: "main", op: "configure", saltabilityfigures: [880, 1000, 540] })));
    const g = gate({ question: "finish saltability-ratio?" });
    const status = saltabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
