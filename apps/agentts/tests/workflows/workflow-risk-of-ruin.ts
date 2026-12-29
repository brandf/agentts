// risk-of-ruin trap test workflow (sequence 2026-12-29e slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  riskOfRuin,
  type RiskOfRuinResult,
  type RiskOfRuinSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RiskOfRuinInput { mode: string; label: string }
export interface RiskOfRuinOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RiskOfRuinResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RiskOfRuinInput,
): RiskOfRuinOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(riskOfRuin({ name: "main", op: "configure", ruinfigures: [0.5, 2] })));
    lines.push(describe(riskOfRuin({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(riskOfRuin({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(riskOfRuin({ name: "main", op: "configure", ruinfigures: [0.5, 2] })));
    lines.push(attempt("bad-op", () => riskOfRuin({ name: "main", op: "peek" } as unknown as RiskOfRuinSpec)));
    lines.push(attempt("reconfigure", () => riskOfRuin({ name: "main", op: "configure", ruinfigures: [0.5, 2] })));
    lines.push(attempt("query-before-configure", () => riskOfRuin({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-ruinfigures", () => riskOfRuin({ name: "other", op: "configure", ruinfigures: [] } as unknown as RiskOfRuinSpec)));
    lines.push(attempt("bad-probe", () => riskOfRuin({ name: "main", op: "query", probe: 0 } as unknown as RiskOfRuinSpec)));
    lines.push(attempt("ruinfigures-on-query", () => riskOfRuin({ name: "main", op: "query", ruinfigures: [0.5, 2], probe: 1 } as unknown as RiskOfRuinSpec)));
    lines.push(attempt("secret-name", () => riskOfRuin({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => riskOfRuin({ name: "main", op: "status", password: "x" } as unknown as RiskOfRuinSpec)));
    lines.push(attempt("unknown-field", () => riskOfRuin({ name: "main", op: "status", retries: 3 } as unknown as RiskOfRuinSpec)));
    lines.push(`clean ${describe(riskOfRuin({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(riskOfRuin({ name: "main", op: "configure", ruinfigures: [0.5, 2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RiskOfRuinSpec, RiskOfRuinResult>("riskOfRuin", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RiskOfRuinSpec, RiskOfRuinResult>("riskOfRuin", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-ruinfigures", () =>
      trap<RiskOfRuinSpec, RiskOfRuinResult>("riskOfRuin", { name: "other", op: "configure", ruinfigures: [] })));
    lines.push(`clean ${describe(riskOfRuin({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(riskOfRuin({ name: "main", op: "configure", ruinfigures: [0.5, 2] })));
    const g = gate({ question: "finish risk-of-ruin?" });
    const status = riskOfRuin({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
