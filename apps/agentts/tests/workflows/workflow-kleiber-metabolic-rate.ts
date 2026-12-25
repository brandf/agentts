// kleiber-metabolic-rate trap test workflow (sequence 2026-12-25y slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kleiberMetabolicRate,
  type KleiberMetabolicRateResult,
  type KleiberMetabolicRateSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KleiberMetabolicRateInput { mode: string; label: string }
export interface KleiberMetabolicRateOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KleiberMetabolicRateResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KleiberMetabolicRateInput,
): KleiberMetabolicRateOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kleiberMetabolicRate({ name: "main", op: "configure", metabolism: [70, 16] })));
    lines.push(describe(kleiberMetabolicRate({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kleiberMetabolicRate({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kleiberMetabolicRate({ name: "main", op: "configure", metabolism: [70, 16] })));
    lines.push(attempt("bad-op", () => kleiberMetabolicRate({ name: "main", op: "peek" } as unknown as KleiberMetabolicRateSpec)));
    lines.push(attempt("reconfigure", () => kleiberMetabolicRate({ name: "main", op: "configure", metabolism: [70, 16] })));
    lines.push(attempt("query-before-configure", () => kleiberMetabolicRate({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-metabolism", () => kleiberMetabolicRate({ name: "other", op: "configure", metabolism: [] } as unknown as KleiberMetabolicRateSpec)));
    lines.push(attempt("bad-probe", () => kleiberMetabolicRate({ name: "main", op: "query", probe: 0 } as unknown as KleiberMetabolicRateSpec)));
    lines.push(attempt("metabolism-on-query", () => kleiberMetabolicRate({ name: "main", op: "query", metabolism: [70, 16], probe: 1 } as unknown as KleiberMetabolicRateSpec)));
    lines.push(attempt("secret-name", () => kleiberMetabolicRate({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kleiberMetabolicRate({ name: "main", op: "status", password: "x" } as unknown as KleiberMetabolicRateSpec)));
    lines.push(attempt("unknown-field", () => kleiberMetabolicRate({ name: "main", op: "status", retries: 3 } as unknown as KleiberMetabolicRateSpec)));
    lines.push(`clean ${describe(kleiberMetabolicRate({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kleiberMetabolicRate({ name: "main", op: "configure", metabolism: [70, 16] })));
    lines.push(attempt("direct-garbage", () =>
      trap<KleiberMetabolicRateSpec, KleiberMetabolicRateResult>("kleiberMetabolicRate", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KleiberMetabolicRateSpec, KleiberMetabolicRateResult>("kleiberMetabolicRate", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-metabolism", () =>
      trap<KleiberMetabolicRateSpec, KleiberMetabolicRateResult>("kleiberMetabolicRate", { name: "other", op: "configure", metabolism: [] })));
    lines.push(`clean ${describe(kleiberMetabolicRate({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kleiberMetabolicRate({ name: "main", op: "configure", metabolism: [70, 16] })));
    const g = gate({ question: "finish kleiber-metabolic-rate?" });
    const status = kleiberMetabolicRate({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
