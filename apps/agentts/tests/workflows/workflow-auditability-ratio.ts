// auditability-ratio trap test workflow (sequence 2026-12-25bc slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  auditabilityRatio,
  type AuditabilityRatioResult,
  type AuditabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AuditabilityRatioInput { mode: string; label: string }
export interface AuditabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AuditabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AuditabilityRatioInput,
): AuditabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(auditabilityRatio({ name: "main", op: "configure", auditabilityfigures: [860, 1000, 740] })));
    lines.push(describe(auditabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(auditabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(auditabilityRatio({ name: "main", op: "configure", auditabilityfigures: [860, 1000, 740] })));
    lines.push(attempt("bad-op", () => auditabilityRatio({ name: "main", op: "peek" } as unknown as AuditabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => auditabilityRatio({ name: "main", op: "configure", auditabilityfigures: [860, 1000, 740] })));
    lines.push(attempt("query-before-configure", () => auditabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-auditabilityfigures", () => auditabilityRatio({ name: "other", op: "configure", auditabilityfigures: [] } as unknown as AuditabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => auditabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AuditabilityRatioSpec)));
    lines.push(attempt("auditabilityfigures-on-query", () => auditabilityRatio({ name: "main", op: "query", auditabilityfigures: [860, 1000, 740], probe: 1 } as unknown as AuditabilityRatioSpec)));
    lines.push(attempt("secret-name", () => auditabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => auditabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AuditabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => auditabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AuditabilityRatioSpec)));
    lines.push(`clean ${describe(auditabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(auditabilityRatio({ name: "main", op: "configure", auditabilityfigures: [860, 1000, 740] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AuditabilityRatioSpec, AuditabilityRatioResult>("auditabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AuditabilityRatioSpec, AuditabilityRatioResult>("auditabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-auditabilityfigures", () =>
      trap<AuditabilityRatioSpec, AuditabilityRatioResult>("auditabilityRatio", { name: "other", op: "configure", auditabilityfigures: [] })));
    lines.push(`clean ${describe(auditabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(auditabilityRatio({ name: "main", op: "configure", auditabilityfigures: [860, 1000, 740] })));
    const g = gate({ question: "finish auditability-ratio?" });
    const status = auditabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
