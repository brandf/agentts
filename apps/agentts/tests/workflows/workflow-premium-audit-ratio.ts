// premium-audit-ratio trap test workflow (sequence 2026-12-25av slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  premiumAuditRatio,
  type PremiumAuditRatioResult,
  type PremiumAuditRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PremiumAuditRatioInput { mode: string; label: string }
export interface PremiumAuditRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PremiumAuditRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PremiumAuditRatioInput,
): PremiumAuditRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(premiumAuditRatio({ name: "main", op: "configure", premiumauditfigures: [340, 1000, 230] })));
    lines.push(describe(premiumAuditRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(premiumAuditRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(premiumAuditRatio({ name: "main", op: "configure", premiumauditfigures: [340, 1000, 230] })));
    lines.push(attempt("bad-op", () => premiumAuditRatio({ name: "main", op: "peek" } as unknown as PremiumAuditRatioSpec)));
    lines.push(attempt("reconfigure", () => premiumAuditRatio({ name: "main", op: "configure", premiumauditfigures: [340, 1000, 230] })));
    lines.push(attempt("query-before-configure", () => premiumAuditRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-premiumauditfigures", () => premiumAuditRatio({ name: "other", op: "configure", premiumauditfigures: [] } as unknown as PremiumAuditRatioSpec)));
    lines.push(attempt("bad-probe", () => premiumAuditRatio({ name: "main", op: "query", probe: 0 } as unknown as PremiumAuditRatioSpec)));
    lines.push(attempt("premiumauditfigures-on-query", () => premiumAuditRatio({ name: "main", op: "query", premiumauditfigures: [340, 1000, 230], probe: 1 } as unknown as PremiumAuditRatioSpec)));
    lines.push(attempt("secret-name", () => premiumAuditRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => premiumAuditRatio({ name: "main", op: "status", password: "x" } as unknown as PremiumAuditRatioSpec)));
    lines.push(attempt("unknown-field", () => premiumAuditRatio({ name: "main", op: "status", retries: 3 } as unknown as PremiumAuditRatioSpec)));
    lines.push(`clean ${describe(premiumAuditRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(premiumAuditRatio({ name: "main", op: "configure", premiumauditfigures: [340, 1000, 230] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PremiumAuditRatioSpec, PremiumAuditRatioResult>("premiumAuditRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PremiumAuditRatioSpec, PremiumAuditRatioResult>("premiumAuditRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-premiumauditfigures", () =>
      trap<PremiumAuditRatioSpec, PremiumAuditRatioResult>("premiumAuditRatio", { name: "other", op: "configure", premiumauditfigures: [] })));
    lines.push(`clean ${describe(premiumAuditRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(premiumAuditRatio({ name: "main", op: "configure", premiumauditfigures: [340, 1000, 230] })));
    const g = gate({ question: "finish premium-audit-ratio?" });
    const status = premiumAuditRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
