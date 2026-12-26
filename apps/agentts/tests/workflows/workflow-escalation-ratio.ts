// escalation-ratio trap test workflow (sequence 2026-12-25aw slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  escalationRatio,
  type EscalationRatioResult,
  type EscalationRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EscalationRatioInput { mode: string; label: string }
export interface EscalationRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EscalationRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EscalationRatioInput,
): EscalationRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(escalationRatio({ name: "main", op: "configure", escalationfigures: [190, 1000, 120] })));
    lines.push(describe(escalationRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(escalationRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(escalationRatio({ name: "main", op: "configure", escalationfigures: [190, 1000, 120] })));
    lines.push(attempt("bad-op", () => escalationRatio({ name: "main", op: "peek" } as unknown as EscalationRatioSpec)));
    lines.push(attempt("reconfigure", () => escalationRatio({ name: "main", op: "configure", escalationfigures: [190, 1000, 120] })));
    lines.push(attempt("query-before-configure", () => escalationRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-escalationfigures", () => escalationRatio({ name: "other", op: "configure", escalationfigures: [] } as unknown as EscalationRatioSpec)));
    lines.push(attempt("bad-probe", () => escalationRatio({ name: "main", op: "query", probe: 0 } as unknown as EscalationRatioSpec)));
    lines.push(attempt("escalationfigures-on-query", () => escalationRatio({ name: "main", op: "query", escalationfigures: [190, 1000, 120], probe: 1 } as unknown as EscalationRatioSpec)));
    lines.push(attempt("secret-name", () => escalationRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => escalationRatio({ name: "main", op: "status", password: "x" } as unknown as EscalationRatioSpec)));
    lines.push(attempt("unknown-field", () => escalationRatio({ name: "main", op: "status", retries: 3 } as unknown as EscalationRatioSpec)));
    lines.push(`clean ${describe(escalationRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(escalationRatio({ name: "main", op: "configure", escalationfigures: [190, 1000, 120] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EscalationRatioSpec, EscalationRatioResult>("escalationRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EscalationRatioSpec, EscalationRatioResult>("escalationRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-escalationfigures", () =>
      trap<EscalationRatioSpec, EscalationRatioResult>("escalationRatio", { name: "other", op: "configure", escalationfigures: [] })));
    lines.push(`clean ${describe(escalationRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(escalationRatio({ name: "main", op: "configure", escalationfigures: [190, 1000, 120] })));
    const g = gate({ question: "finish escalation-ratio?" });
    const status = escalationRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
