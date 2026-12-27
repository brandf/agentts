// expirability-ratio trap test workflow (sequence 2026-12-25cj slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  expirabilityRatio,
  type ExpirabilityRatioResult,
  type ExpirabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExpirabilityRatioInput { mode: string; label: string }
export interface ExpirabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExpirabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExpirabilityRatioInput,
): ExpirabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(expirabilityRatio({ name: "main", op: "configure", expirabilityfigures: [780, 1000, 520] })));
    lines.push(describe(expirabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(expirabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(expirabilityRatio({ name: "main", op: "configure", expirabilityfigures: [780, 1000, 520] })));
    lines.push(attempt("bad-op", () => expirabilityRatio({ name: "main", op: "peek" } as unknown as ExpirabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => expirabilityRatio({ name: "main", op: "configure", expirabilityfigures: [780, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => expirabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-expirabilityfigures", () => expirabilityRatio({ name: "other", op: "configure", expirabilityfigures: [] } as unknown as ExpirabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => expirabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ExpirabilityRatioSpec)));
    lines.push(attempt("expirabilityfigures-on-query", () => expirabilityRatio({ name: "main", op: "query", expirabilityfigures: [780, 1000, 520], probe: 1 } as unknown as ExpirabilityRatioSpec)));
    lines.push(attempt("secret-name", () => expirabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => expirabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ExpirabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => expirabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ExpirabilityRatioSpec)));
    lines.push(`clean ${describe(expirabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(expirabilityRatio({ name: "main", op: "configure", expirabilityfigures: [780, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExpirabilityRatioSpec, ExpirabilityRatioResult>("expirabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExpirabilityRatioSpec, ExpirabilityRatioResult>("expirabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-expirabilityfigures", () =>
      trap<ExpirabilityRatioSpec, ExpirabilityRatioResult>("expirabilityRatio", { name: "other", op: "configure", expirabilityfigures: [] })));
    lines.push(`clean ${describe(expirabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(expirabilityRatio({ name: "main", op: "configure", expirabilityfigures: [780, 1000, 520] })));
    const g = gate({ question: "finish expirability-ratio?" });
    const status = expirabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
