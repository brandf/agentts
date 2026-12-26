// claims-settlement-ratio trap test workflow (sequence 2026-12-25as slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  claimsSettlementRatio,
  type ClaimsSettlementRatioResult,
  type ClaimsSettlementRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ClaimsSettlementRatioInput { mode: string; label: string }
export interface ClaimsSettlementRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ClaimsSettlementRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ClaimsSettlementRatioInput,
): ClaimsSettlementRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(claimsSettlementRatio({ name: "main", op: "configure", claimssettlementfigures: [860, 1000, 700] })));
    lines.push(describe(claimsSettlementRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(claimsSettlementRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(claimsSettlementRatio({ name: "main", op: "configure", claimssettlementfigures: [860, 1000, 700] })));
    lines.push(attempt("bad-op", () => claimsSettlementRatio({ name: "main", op: "peek" } as unknown as ClaimsSettlementRatioSpec)));
    lines.push(attempt("reconfigure", () => claimsSettlementRatio({ name: "main", op: "configure", claimssettlementfigures: [860, 1000, 700] })));
    lines.push(attempt("query-before-configure", () => claimsSettlementRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-claimssettlementfigures", () => claimsSettlementRatio({ name: "other", op: "configure", claimssettlementfigures: [] } as unknown as ClaimsSettlementRatioSpec)));
    lines.push(attempt("bad-probe", () => claimsSettlementRatio({ name: "main", op: "query", probe: 0 } as unknown as ClaimsSettlementRatioSpec)));
    lines.push(attempt("claimssettlementfigures-on-query", () => claimsSettlementRatio({ name: "main", op: "query", claimssettlementfigures: [860, 1000, 700], probe: 1 } as unknown as ClaimsSettlementRatioSpec)));
    lines.push(attempt("secret-name", () => claimsSettlementRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => claimsSettlementRatio({ name: "main", op: "status", password: "x" } as unknown as ClaimsSettlementRatioSpec)));
    lines.push(attempt("unknown-field", () => claimsSettlementRatio({ name: "main", op: "status", retries: 3 } as unknown as ClaimsSettlementRatioSpec)));
    lines.push(`clean ${describe(claimsSettlementRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(claimsSettlementRatio({ name: "main", op: "configure", claimssettlementfigures: [860, 1000, 700] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ClaimsSettlementRatioSpec, ClaimsSettlementRatioResult>("claimsSettlementRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ClaimsSettlementRatioSpec, ClaimsSettlementRatioResult>("claimsSettlementRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-claimssettlementfigures", () =>
      trap<ClaimsSettlementRatioSpec, ClaimsSettlementRatioResult>("claimsSettlementRatio", { name: "other", op: "configure", claimssettlementfigures: [] })));
    lines.push(`clean ${describe(claimsSettlementRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(claimsSettlementRatio({ name: "main", op: "configure", claimssettlementfigures: [860, 1000, 700] })));
    const g = gate({ question: "finish claims-settlement-ratio?" });
    const status = claimsSettlementRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
