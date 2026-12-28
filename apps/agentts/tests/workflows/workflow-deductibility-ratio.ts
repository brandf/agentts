// deductibility-ratio trap test workflow (sequence 2026-12-25cn slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deductibilityRatio,
  type DeductibilityRatioResult,
  type DeductibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeductibilityRatioInput { mode: string; label: string }
export interface DeductibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeductibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeductibilityRatioInput,
): DeductibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deductibilityRatio({ name: "main", op: "configure", deductibilityfigures: [710, 1000, 430] })));
    lines.push(describe(deductibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(deductibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deductibilityRatio({ name: "main", op: "configure", deductibilityfigures: [710, 1000, 430] })));
    lines.push(attempt("bad-op", () => deductibilityRatio({ name: "main", op: "peek" } as unknown as DeductibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => deductibilityRatio({ name: "main", op: "configure", deductibilityfigures: [710, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => deductibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-deductibilityfigures", () => deductibilityRatio({ name: "other", op: "configure", deductibilityfigures: [] } as unknown as DeductibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => deductibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DeductibilityRatioSpec)));
    lines.push(attempt("deductibilityfigures-on-query", () => deductibilityRatio({ name: "main", op: "query", deductibilityfigures: [710, 1000, 430], probe: 1 } as unknown as DeductibilityRatioSpec)));
    lines.push(attempt("secret-name", () => deductibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deductibilityRatio({ name: "main", op: "status", password: "x" } as unknown as DeductibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => deductibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DeductibilityRatioSpec)));
    lines.push(`clean ${describe(deductibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deductibilityRatio({ name: "main", op: "configure", deductibilityfigures: [710, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeductibilityRatioSpec, DeductibilityRatioResult>("deductibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeductibilityRatioSpec, DeductibilityRatioResult>("deductibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-deductibilityfigures", () =>
      trap<DeductibilityRatioSpec, DeductibilityRatioResult>("deductibilityRatio", { name: "other", op: "configure", deductibilityfigures: [] })));
    lines.push(`clean ${describe(deductibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deductibilityRatio({ name: "main", op: "configure", deductibilityfigures: [710, 1000, 430] })));
    const g = gate({ question: "finish deductibility-ratio?" });
    const status = deductibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
