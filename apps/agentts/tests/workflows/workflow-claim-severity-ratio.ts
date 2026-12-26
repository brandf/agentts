// claim-severity-ratio trap test workflow (sequence 2026-12-25aq slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  claimSeverityRatio,
  type ClaimSeverityRatioResult,
  type ClaimSeverityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ClaimSeverityRatioInput { mode: string; label: string }
export interface ClaimSeverityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ClaimSeverityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ClaimSeverityRatioInput,
): ClaimSeverityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(claimSeverityRatio({ name: "main", op: "configure", claimseverityfigures: [450, 1000, 300] })));
    lines.push(describe(claimSeverityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(claimSeverityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(claimSeverityRatio({ name: "main", op: "configure", claimseverityfigures: [450, 1000, 300] })));
    lines.push(attempt("bad-op", () => claimSeverityRatio({ name: "main", op: "peek" } as unknown as ClaimSeverityRatioSpec)));
    lines.push(attempt("reconfigure", () => claimSeverityRatio({ name: "main", op: "configure", claimseverityfigures: [450, 1000, 300] })));
    lines.push(attempt("query-before-configure", () => claimSeverityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-claimseverityfigures", () => claimSeverityRatio({ name: "other", op: "configure", claimseverityfigures: [] } as unknown as ClaimSeverityRatioSpec)));
    lines.push(attempt("bad-probe", () => claimSeverityRatio({ name: "main", op: "query", probe: 0 } as unknown as ClaimSeverityRatioSpec)));
    lines.push(attempt("claimseverityfigures-on-query", () => claimSeverityRatio({ name: "main", op: "query", claimseverityfigures: [450, 1000, 300], probe: 1 } as unknown as ClaimSeverityRatioSpec)));
    lines.push(attempt("secret-name", () => claimSeverityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => claimSeverityRatio({ name: "main", op: "status", password: "x" } as unknown as ClaimSeverityRatioSpec)));
    lines.push(attempt("unknown-field", () => claimSeverityRatio({ name: "main", op: "status", retries: 3 } as unknown as ClaimSeverityRatioSpec)));
    lines.push(`clean ${describe(claimSeverityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(claimSeverityRatio({ name: "main", op: "configure", claimseverityfigures: [450, 1000, 300] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ClaimSeverityRatioSpec, ClaimSeverityRatioResult>("claimSeverityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ClaimSeverityRatioSpec, ClaimSeverityRatioResult>("claimSeverityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-claimseverityfigures", () =>
      trap<ClaimSeverityRatioSpec, ClaimSeverityRatioResult>("claimSeverityRatio", { name: "other", op: "configure", claimseverityfigures: [] })));
    lines.push(`clean ${describe(claimSeverityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(claimSeverityRatio({ name: "main", op: "configure", claimseverityfigures: [450, 1000, 300] })));
    const g = gate({ question: "finish claim-severity-ratio?" });
    const status = claimSeverityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
