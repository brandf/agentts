// accuracy-ratio trap test workflow (sequence 2026-12-25ay slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  accuracyRatio,
  type AccuracyRatioResult,
  type AccuracyRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AccuracyRatioInput { mode: string; label: string }
export interface AccuracyRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AccuracyRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AccuracyRatioInput,
): AccuracyRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(accuracyRatio({ name: "main", op: "configure", accuracyfigures: [930, 1000, 870] })));
    lines.push(describe(accuracyRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(accuracyRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(accuracyRatio({ name: "main", op: "configure", accuracyfigures: [930, 1000, 870] })));
    lines.push(attempt("bad-op", () => accuracyRatio({ name: "main", op: "peek" } as unknown as AccuracyRatioSpec)));
    lines.push(attempt("reconfigure", () => accuracyRatio({ name: "main", op: "configure", accuracyfigures: [930, 1000, 870] })));
    lines.push(attempt("query-before-configure", () => accuracyRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-accuracyfigures", () => accuracyRatio({ name: "other", op: "configure", accuracyfigures: [] } as unknown as AccuracyRatioSpec)));
    lines.push(attempt("bad-probe", () => accuracyRatio({ name: "main", op: "query", probe: 0 } as unknown as AccuracyRatioSpec)));
    lines.push(attempt("accuracyfigures-on-query", () => accuracyRatio({ name: "main", op: "query", accuracyfigures: [930, 1000, 870], probe: 1 } as unknown as AccuracyRatioSpec)));
    lines.push(attempt("secret-name", () => accuracyRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => accuracyRatio({ name: "main", op: "status", password: "x" } as unknown as AccuracyRatioSpec)));
    lines.push(attempt("unknown-field", () => accuracyRatio({ name: "main", op: "status", retries: 3 } as unknown as AccuracyRatioSpec)));
    lines.push(`clean ${describe(accuracyRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(accuracyRatio({ name: "main", op: "configure", accuracyfigures: [930, 1000, 870] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AccuracyRatioSpec, AccuracyRatioResult>("accuracyRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AccuracyRatioSpec, AccuracyRatioResult>("accuracyRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-accuracyfigures", () =>
      trap<AccuracyRatioSpec, AccuracyRatioResult>("accuracyRatio", { name: "other", op: "configure", accuracyfigures: [] })));
    lines.push(`clean ${describe(accuracyRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(accuracyRatio({ name: "main", op: "configure", accuracyfigures: [930, 1000, 870] })));
    const g = gate({ question: "finish accuracy-ratio?" });
    const status = accuracyRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
