// audit-ratio trap test workflow (sequence 2026-12-25av slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  auditRatio,
  type AuditRatioResult,
  type AuditRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AuditRatioInput { mode: string; label: string }
export interface AuditRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AuditRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AuditRatioInput,
): AuditRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(auditRatio({ name: "main", op: "configure", auditfigures: [370, 1000, 260] })));
    lines.push(describe(auditRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(auditRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(auditRatio({ name: "main", op: "configure", auditfigures: [370, 1000, 260] })));
    lines.push(attempt("bad-op", () => auditRatio({ name: "main", op: "peek" } as unknown as AuditRatioSpec)));
    lines.push(attempt("reconfigure", () => auditRatio({ name: "main", op: "configure", auditfigures: [370, 1000, 260] })));
    lines.push(attempt("query-before-configure", () => auditRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-auditfigures", () => auditRatio({ name: "other", op: "configure", auditfigures: [] } as unknown as AuditRatioSpec)));
    lines.push(attempt("bad-probe", () => auditRatio({ name: "main", op: "query", probe: 0 } as unknown as AuditRatioSpec)));
    lines.push(attempt("auditfigures-on-query", () => auditRatio({ name: "main", op: "query", auditfigures: [370, 1000, 260], probe: 1 } as unknown as AuditRatioSpec)));
    lines.push(attempt("secret-name", () => auditRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => auditRatio({ name: "main", op: "status", password: "x" } as unknown as AuditRatioSpec)));
    lines.push(attempt("unknown-field", () => auditRatio({ name: "main", op: "status", retries: 3 } as unknown as AuditRatioSpec)));
    lines.push(`clean ${describe(auditRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(auditRatio({ name: "main", op: "configure", auditfigures: [370, 1000, 260] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AuditRatioSpec, AuditRatioResult>("auditRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AuditRatioSpec, AuditRatioResult>("auditRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-auditfigures", () =>
      trap<AuditRatioSpec, AuditRatioResult>("auditRatio", { name: "other", op: "configure", auditfigures: [] })));
    lines.push(`clean ${describe(auditRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(auditRatio({ name: "main", op: "configure", auditfigures: [370, 1000, 260] })));
    const g = gate({ question: "finish audit-ratio?" });
    const status = auditRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
