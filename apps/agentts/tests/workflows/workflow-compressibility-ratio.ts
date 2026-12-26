// compressibility-ratio trap test workflow (sequence 2026-12-25bh slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  compressibilityRatio,
  type CompressibilityRatioResult,
  type CompressibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CompressibilityRatioInput { mode: string; label: string }
export interface CompressibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CompressibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CompressibilityRatioInput,
): CompressibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(compressibilityRatio({ name: "main", op: "configure", compressibilityfigures: [680, 1000, 430] })));
    lines.push(describe(compressibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(compressibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(compressibilityRatio({ name: "main", op: "configure", compressibilityfigures: [680, 1000, 430] })));
    lines.push(attempt("bad-op", () => compressibilityRatio({ name: "main", op: "peek" } as unknown as CompressibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => compressibilityRatio({ name: "main", op: "configure", compressibilityfigures: [680, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => compressibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-compressibilityfigures", () => compressibilityRatio({ name: "other", op: "configure", compressibilityfigures: [] } as unknown as CompressibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => compressibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CompressibilityRatioSpec)));
    lines.push(attempt("compressibilityfigures-on-query", () => compressibilityRatio({ name: "main", op: "query", compressibilityfigures: [680, 1000, 430], probe: 1 } as unknown as CompressibilityRatioSpec)));
    lines.push(attempt("secret-name", () => compressibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => compressibilityRatio({ name: "main", op: "status", password: "x" } as unknown as CompressibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => compressibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CompressibilityRatioSpec)));
    lines.push(`clean ${describe(compressibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(compressibilityRatio({ name: "main", op: "configure", compressibilityfigures: [680, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CompressibilityRatioSpec, CompressibilityRatioResult>("compressibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CompressibilityRatioSpec, CompressibilityRatioResult>("compressibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-compressibilityfigures", () =>
      trap<CompressibilityRatioSpec, CompressibilityRatioResult>("compressibilityRatio", { name: "other", op: "configure", compressibilityfigures: [] })));
    lines.push(`clean ${describe(compressibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(compressibilityRatio({ name: "main", op: "configure", compressibilityfigures: [680, 1000, 430] })));
    const g = gate({ question: "finish compressibility-ratio?" });
    const status = compressibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
