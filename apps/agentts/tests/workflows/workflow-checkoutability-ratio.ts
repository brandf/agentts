// checkoutability-ratio trap test workflow (sequence 2026-12-25cv slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  checkoutabilityRatio,
  type CheckoutabilityRatioResult,
  type CheckoutabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CheckoutabilityRatioInput { mode: string; label: string }
export interface CheckoutabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CheckoutabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CheckoutabilityRatioInput,
): CheckoutabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(checkoutabilityRatio({ name: "main", op: "configure", checkoutabilityfigures: [860, 1000, 590] })));
    lines.push(describe(checkoutabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(checkoutabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(checkoutabilityRatio({ name: "main", op: "configure", checkoutabilityfigures: [860, 1000, 590] })));
    lines.push(attempt("bad-op", () => checkoutabilityRatio({ name: "main", op: "peek" } as unknown as CheckoutabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => checkoutabilityRatio({ name: "main", op: "configure", checkoutabilityfigures: [860, 1000, 590] })));
    lines.push(attempt("query-before-configure", () => checkoutabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-checkoutabilityfigures", () => checkoutabilityRatio({ name: "other", op: "configure", checkoutabilityfigures: [] } as unknown as CheckoutabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => checkoutabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CheckoutabilityRatioSpec)));
    lines.push(attempt("checkoutabilityfigures-on-query", () => checkoutabilityRatio({ name: "main", op: "query", checkoutabilityfigures: [860, 1000, 590], probe: 1 } as unknown as CheckoutabilityRatioSpec)));
    lines.push(attempt("secret-name", () => checkoutabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => checkoutabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CheckoutabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => checkoutabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CheckoutabilityRatioSpec)));
    lines.push(`clean ${describe(checkoutabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(checkoutabilityRatio({ name: "main", op: "configure", checkoutabilityfigures: [860, 1000, 590] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CheckoutabilityRatioSpec, CheckoutabilityRatioResult>("checkoutabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CheckoutabilityRatioSpec, CheckoutabilityRatioResult>("checkoutabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-checkoutabilityfigures", () =>
      trap<CheckoutabilityRatioSpec, CheckoutabilityRatioResult>("checkoutabilityRatio", { name: "other", op: "configure", checkoutabilityfigures: [] })));
    lines.push(`clean ${describe(checkoutabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(checkoutabilityRatio({ name: "main", op: "configure", checkoutabilityfigures: [860, 1000, 590] })));
    const g = gate({ question: "finish checkoutability-ratio?" });
    const status = checkoutabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
