// interruptibility-ratio trap test workflow (sequence 2026-12-25bz slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  interruptibilityRatio,
  type InterruptibilityRatioResult,
  type InterruptibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InterruptibilityRatioInput { mode: string; label: string }
export interface InterruptibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InterruptibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InterruptibilityRatioInput,
): InterruptibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(interruptibilityRatio({ name: "main", op: "configure", interruptibilityfigures: [780, 1000, 500] })));
    lines.push(describe(interruptibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(interruptibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(interruptibilityRatio({ name: "main", op: "configure", interruptibilityfigures: [780, 1000, 500] })));
    lines.push(attempt("bad-op", () => interruptibilityRatio({ name: "main", op: "peek" } as unknown as InterruptibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => interruptibilityRatio({ name: "main", op: "configure", interruptibilityfigures: [780, 1000, 500] })));
    lines.push(attempt("query-before-configure", () => interruptibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-interruptibilityfigures", () => interruptibilityRatio({ name: "other", op: "configure", interruptibilityfigures: [] } as unknown as InterruptibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => interruptibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as InterruptibilityRatioSpec)));
    lines.push(attempt("interruptibilityfigures-on-query", () => interruptibilityRatio({ name: "main", op: "query", interruptibilityfigures: [780, 1000, 500], probe: 1 } as unknown as InterruptibilityRatioSpec)));
    lines.push(attempt("secret-name", () => interruptibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => interruptibilityRatio({ name: "main", op: "status", password: "x" } as unknown as InterruptibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => interruptibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as InterruptibilityRatioSpec)));
    lines.push(`clean ${describe(interruptibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(interruptibilityRatio({ name: "main", op: "configure", interruptibilityfigures: [780, 1000, 500] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InterruptibilityRatioSpec, InterruptibilityRatioResult>("interruptibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InterruptibilityRatioSpec, InterruptibilityRatioResult>("interruptibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-interruptibilityfigures", () =>
      trap<InterruptibilityRatioSpec, InterruptibilityRatioResult>("interruptibilityRatio", { name: "other", op: "configure", interruptibilityfigures: [] })));
    lines.push(`clean ${describe(interruptibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(interruptibilityRatio({ name: "main", op: "configure", interruptibilityfigures: [780, 1000, 500] })));
    const g = gate({ question: "finish interruptibility-ratio?" });
    const status = interruptibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
