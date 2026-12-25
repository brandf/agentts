// hamilton-rule trap test workflow (sequence 2026-12-25y slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hamiltonRule,
  type HamiltonRuleResult,
  type HamiltonRuleSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HamiltonRuleInput { mode: string; label: string }
export interface HamiltonRuleOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HamiltonRuleResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HamiltonRuleInput,
): HamiltonRuleOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hamiltonRule({ name: "main", op: "configure", kinship: [0.5, 4, 1] })));
    lines.push(describe(hamiltonRule({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hamiltonRule({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hamiltonRule({ name: "main", op: "configure", kinship: [0.5, 4, 1] })));
    lines.push(attempt("bad-op", () => hamiltonRule({ name: "main", op: "peek" } as unknown as HamiltonRuleSpec)));
    lines.push(attempt("reconfigure", () => hamiltonRule({ name: "main", op: "configure", kinship: [0.5, 4, 1] })));
    lines.push(attempt("query-before-configure", () => hamiltonRule({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-kinship", () => hamiltonRule({ name: "other", op: "configure", kinship: [] } as unknown as HamiltonRuleSpec)));
    lines.push(attempt("bad-probe", () => hamiltonRule({ name: "main", op: "query", probe: 0 } as unknown as HamiltonRuleSpec)));
    lines.push(attempt("kinship-on-query", () => hamiltonRule({ name: "main", op: "query", kinship: [0.5, 4, 1], probe: 1 } as unknown as HamiltonRuleSpec)));
    lines.push(attempt("secret-name", () => hamiltonRule({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hamiltonRule({ name: "main", op: "status", password: "x" } as unknown as HamiltonRuleSpec)));
    lines.push(attempt("unknown-field", () => hamiltonRule({ name: "main", op: "status", retries: 3 } as unknown as HamiltonRuleSpec)));
    lines.push(`clean ${describe(hamiltonRule({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hamiltonRule({ name: "main", op: "configure", kinship: [0.5, 4, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HamiltonRuleSpec, HamiltonRuleResult>("hamiltonRule", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HamiltonRuleSpec, HamiltonRuleResult>("hamiltonRule", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-kinship", () =>
      trap<HamiltonRuleSpec, HamiltonRuleResult>("hamiltonRule", { name: "other", op: "configure", kinship: [] })));
    lines.push(`clean ${describe(hamiltonRule({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hamiltonRule({ name: "main", op: "configure", kinship: [0.5, 4, 1] })));
    const g = gate({ question: "finish hamilton-rule?" });
    const status = hamiltonRule({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
