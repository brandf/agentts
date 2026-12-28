// quarantinability-ratio trap test workflow (sequence 2026-12-25cz slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  quarantinabilityRatio,
  type QuarantinabilityRatioResult,
  type QuarantinabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface QuarantinabilityRatioInput { mode: string; label: string }
export interface QuarantinabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: QuarantinabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: QuarantinabilityRatioInput,
): QuarantinabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(quarantinabilityRatio({ name: "main", op: "configure", quarantinabilityfigures: [710, 1000, 330] })));
    lines.push(describe(quarantinabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(quarantinabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(quarantinabilityRatio({ name: "main", op: "configure", quarantinabilityfigures: [710, 1000, 330] })));
    lines.push(attempt("bad-op", () => quarantinabilityRatio({ name: "main", op: "peek" } as unknown as QuarantinabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => quarantinabilityRatio({ name: "main", op: "configure", quarantinabilityfigures: [710, 1000, 330] })));
    lines.push(attempt("query-before-configure", () => quarantinabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-quarantinabilityfigures", () => quarantinabilityRatio({ name: "other", op: "configure", quarantinabilityfigures: [] } as unknown as QuarantinabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => quarantinabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as QuarantinabilityRatioSpec)));
    lines.push(attempt("quarantinabilityfigures-on-query", () => quarantinabilityRatio({ name: "main", op: "query", quarantinabilityfigures: [710, 1000, 330], probe: 1 } as unknown as QuarantinabilityRatioSpec)));
    lines.push(attempt("secret-name", () => quarantinabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => quarantinabilityRatio({ name: "main", op: "status", password: "x" } as unknown as QuarantinabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => quarantinabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as QuarantinabilityRatioSpec)));
    lines.push(`clean ${describe(quarantinabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(quarantinabilityRatio({ name: "main", op: "configure", quarantinabilityfigures: [710, 1000, 330] })));
    lines.push(attempt("direct-garbage", () =>
      trap<QuarantinabilityRatioSpec, QuarantinabilityRatioResult>("quarantinabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<QuarantinabilityRatioSpec, QuarantinabilityRatioResult>("quarantinabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-quarantinabilityfigures", () =>
      trap<QuarantinabilityRatioSpec, QuarantinabilityRatioResult>("quarantinabilityRatio", { name: "other", op: "configure", quarantinabilityfigures: [] })));
    lines.push(`clean ${describe(quarantinabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(quarantinabilityRatio({ name: "main", op: "configure", quarantinabilityfigures: [710, 1000, 330] })));
    const g = gate({ question: "finish quarantinability-ratio?" });
    const status = quarantinabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
