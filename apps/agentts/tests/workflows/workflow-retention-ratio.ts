// retention-ratio trap test workflow (sequence 2026-12-25aq slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  retentionRatio,
  type RetentionRatioResult,
  type RetentionRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RetentionRatioInput { mode: string; label: string }
export interface RetentionRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RetentionRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RetentionRatioInput,
): RetentionRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(retentionRatio({ name: "main", op: "configure", retentionfigures: [750, 1000, 500] })));
    lines.push(describe(retentionRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(retentionRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(retentionRatio({ name: "main", op: "configure", retentionfigures: [750, 1000, 500] })));
    lines.push(attempt("bad-op", () => retentionRatio({ name: "main", op: "peek" } as unknown as RetentionRatioSpec)));
    lines.push(attempt("reconfigure", () => retentionRatio({ name: "main", op: "configure", retentionfigures: [750, 1000, 500] })));
    lines.push(attempt("query-before-configure", () => retentionRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-retentionfigures", () => retentionRatio({ name: "other", op: "configure", retentionfigures: [] } as unknown as RetentionRatioSpec)));
    lines.push(attempt("bad-probe", () => retentionRatio({ name: "main", op: "query", probe: 0 } as unknown as RetentionRatioSpec)));
    lines.push(attempt("retentionfigures-on-query", () => retentionRatio({ name: "main", op: "query", retentionfigures: [750, 1000, 500], probe: 1 } as unknown as RetentionRatioSpec)));
    lines.push(attempt("secret-name", () => retentionRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => retentionRatio({ name: "main", op: "status", password: "x" } as unknown as RetentionRatioSpec)));
    lines.push(attempt("unknown-field", () => retentionRatio({ name: "main", op: "status", retries: 3 } as unknown as RetentionRatioSpec)));
    lines.push(`clean ${describe(retentionRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(retentionRatio({ name: "main", op: "configure", retentionfigures: [750, 1000, 500] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RetentionRatioSpec, RetentionRatioResult>("retentionRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RetentionRatioSpec, RetentionRatioResult>("retentionRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-retentionfigures", () =>
      trap<RetentionRatioSpec, RetentionRatioResult>("retentionRatio", { name: "other", op: "configure", retentionfigures: [] })));
    lines.push(`clean ${describe(retentionRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(retentionRatio({ name: "main", op: "configure", retentionfigures: [750, 1000, 500] })));
    const g = gate({ question: "finish retention-ratio?" });
    const status = retentionRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
