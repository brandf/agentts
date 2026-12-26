// agents-balance-ratio trap test workflow (sequence 2026-12-25ar slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  agentsBalanceRatio,
  type AgentsBalanceRatioResult,
  type AgentsBalanceRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AgentsBalanceRatioInput { mode: string; label: string }
export interface AgentsBalanceRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AgentsBalanceRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AgentsBalanceRatioInput,
): AgentsBalanceRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(agentsBalanceRatio({ name: "main", op: "configure", agentsbalancefigures: [90, 1000, 70] })));
    lines.push(describe(agentsBalanceRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(agentsBalanceRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(agentsBalanceRatio({ name: "main", op: "configure", agentsbalancefigures: [90, 1000, 70] })));
    lines.push(attempt("bad-op", () => agentsBalanceRatio({ name: "main", op: "peek" } as unknown as AgentsBalanceRatioSpec)));
    lines.push(attempt("reconfigure", () => agentsBalanceRatio({ name: "main", op: "configure", agentsbalancefigures: [90, 1000, 70] })));
    lines.push(attempt("query-before-configure", () => agentsBalanceRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-agentsbalancefigures", () => agentsBalanceRatio({ name: "other", op: "configure", agentsbalancefigures: [] } as unknown as AgentsBalanceRatioSpec)));
    lines.push(attempt("bad-probe", () => agentsBalanceRatio({ name: "main", op: "query", probe: 0 } as unknown as AgentsBalanceRatioSpec)));
    lines.push(attempt("agentsbalancefigures-on-query", () => agentsBalanceRatio({ name: "main", op: "query", agentsbalancefigures: [90, 1000, 70], probe: 1 } as unknown as AgentsBalanceRatioSpec)));
    lines.push(attempt("secret-name", () => agentsBalanceRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => agentsBalanceRatio({ name: "main", op: "status", password: "x" } as unknown as AgentsBalanceRatioSpec)));
    lines.push(attempt("unknown-field", () => agentsBalanceRatio({ name: "main", op: "status", retries: 3 } as unknown as AgentsBalanceRatioSpec)));
    lines.push(`clean ${describe(agentsBalanceRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(agentsBalanceRatio({ name: "main", op: "configure", agentsbalancefigures: [90, 1000, 70] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AgentsBalanceRatioSpec, AgentsBalanceRatioResult>("agentsBalanceRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AgentsBalanceRatioSpec, AgentsBalanceRatioResult>("agentsBalanceRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-agentsbalancefigures", () =>
      trap<AgentsBalanceRatioSpec, AgentsBalanceRatioResult>("agentsBalanceRatio", { name: "other", op: "configure", agentsbalancefigures: [] })));
    lines.push(`clean ${describe(agentsBalanceRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(agentsBalanceRatio({ name: "main", op: "configure", agentsbalancefigures: [90, 1000, 70] })));
    const g = gate({ question: "finish agents-balance-ratio?" });
    const status = agentsBalanceRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
