// retryability-ratio trap test workflow (sequence 2026-12-25bg slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  retryabilityRatio,
  type RetryabilityRatioResult,
  type RetryabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RetryabilityRatioInput { mode: string; label: string }
export interface RetryabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RetryabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RetryabilityRatioInput,
): RetryabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(retryabilityRatio({ name: "main", op: "configure", retryabilityfigures: [770, 1000, 520] })));
    lines.push(describe(retryabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(retryabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(retryabilityRatio({ name: "main", op: "configure", retryabilityfigures: [770, 1000, 520] })));
    lines.push(attempt("bad-op", () => retryabilityRatio({ name: "main", op: "peek" } as unknown as RetryabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => retryabilityRatio({ name: "main", op: "configure", retryabilityfigures: [770, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => retryabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-retryabilityfigures", () => retryabilityRatio({ name: "other", op: "configure", retryabilityfigures: [] } as unknown as RetryabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => retryabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RetryabilityRatioSpec)));
    lines.push(attempt("retryabilityfigures-on-query", () => retryabilityRatio({ name: "main", op: "query", retryabilityfigures: [770, 1000, 520], probe: 1 } as unknown as RetryabilityRatioSpec)));
    lines.push(attempt("secret-name", () => retryabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => retryabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RetryabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => retryabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RetryabilityRatioSpec)));
    lines.push(`clean ${describe(retryabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(retryabilityRatio({ name: "main", op: "configure", retryabilityfigures: [770, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RetryabilityRatioSpec, RetryabilityRatioResult>("retryabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RetryabilityRatioSpec, RetryabilityRatioResult>("retryabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-retryabilityfigures", () =>
      trap<RetryabilityRatioSpec, RetryabilityRatioResult>("retryabilityRatio", { name: "other", op: "configure", retryabilityfigures: [] })));
    lines.push(`clean ${describe(retryabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(retryabilityRatio({ name: "main", op: "configure", retryabilityfigures: [770, 1000, 520] })));
    const g = gate({ question: "finish retryability-ratio?" });
    const status = retryabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
