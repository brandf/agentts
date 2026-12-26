// retained-earnings-ratio trap test workflow (sequence 2026-12-25aj slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  retainedEarningsRatio,
  type RetainedEarningsRatioResult,
  type RetainedEarningsRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RetainedEarningsRatioInput { mode: string; label: string }
export interface RetainedEarningsRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RetainedEarningsRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RetainedEarningsRatioInput,
): RetainedEarningsRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(retainedEarningsRatio({ name: "main", op: "configure", retainedfigures: [300, 1000, 50] })));
    lines.push(describe(retainedEarningsRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(retainedEarningsRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(retainedEarningsRatio({ name: "main", op: "configure", retainedfigures: [300, 1000, 50] })));
    lines.push(attempt("bad-op", () => retainedEarningsRatio({ name: "main", op: "peek" } as unknown as RetainedEarningsRatioSpec)));
    lines.push(attempt("reconfigure", () => retainedEarningsRatio({ name: "main", op: "configure", retainedfigures: [300, 1000, 50] })));
    lines.push(attempt("query-before-configure", () => retainedEarningsRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-retainedfigures", () => retainedEarningsRatio({ name: "other", op: "configure", retainedfigures: [] } as unknown as RetainedEarningsRatioSpec)));
    lines.push(attempt("bad-probe", () => retainedEarningsRatio({ name: "main", op: "query", probe: 0 } as unknown as RetainedEarningsRatioSpec)));
    lines.push(attempt("retainedfigures-on-query", () => retainedEarningsRatio({ name: "main", op: "query", retainedfigures: [300, 1000, 50], probe: 1 } as unknown as RetainedEarningsRatioSpec)));
    lines.push(attempt("secret-name", () => retainedEarningsRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => retainedEarningsRatio({ name: "main", op: "status", password: "x" } as unknown as RetainedEarningsRatioSpec)));
    lines.push(attempt("unknown-field", () => retainedEarningsRatio({ name: "main", op: "status", retries: 3 } as unknown as RetainedEarningsRatioSpec)));
    lines.push(`clean ${describe(retainedEarningsRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(retainedEarningsRatio({ name: "main", op: "configure", retainedfigures: [300, 1000, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RetainedEarningsRatioSpec, RetainedEarningsRatioResult>("retainedEarningsRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RetainedEarningsRatioSpec, RetainedEarningsRatioResult>("retainedEarningsRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-retainedfigures", () =>
      trap<RetainedEarningsRatioSpec, RetainedEarningsRatioResult>("retainedEarningsRatio", { name: "other", op: "configure", retainedfigures: [] })));
    lines.push(`clean ${describe(retainedEarningsRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(retainedEarningsRatio({ name: "main", op: "configure", retainedfigures: [300, 1000, 50] })));
    const g = gate({ question: "finish retained-earnings-ratio?" });
    const status = retainedEarningsRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
