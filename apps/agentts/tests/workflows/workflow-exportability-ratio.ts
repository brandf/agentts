// exportability-ratio trap test workflow (sequence 2026-12-25bj slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  exportabilityRatio,
  type ExportabilityRatioResult,
  type ExportabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExportabilityRatioInput { mode: string; label: string }
export interface ExportabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExportabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExportabilityRatioInput,
): ExportabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(exportabilityRatio({ name: "main", op: "configure", exportabilityfigures: [710, 1000, 480] })));
    lines.push(describe(exportabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(exportabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(exportabilityRatio({ name: "main", op: "configure", exportabilityfigures: [710, 1000, 480] })));
    lines.push(attempt("bad-op", () => exportabilityRatio({ name: "main", op: "peek" } as unknown as ExportabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => exportabilityRatio({ name: "main", op: "configure", exportabilityfigures: [710, 1000, 480] })));
    lines.push(attempt("query-before-configure", () => exportabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-exportabilityfigures", () => exportabilityRatio({ name: "other", op: "configure", exportabilityfigures: [] } as unknown as ExportabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => exportabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ExportabilityRatioSpec)));
    lines.push(attempt("exportabilityfigures-on-query", () => exportabilityRatio({ name: "main", op: "query", exportabilityfigures: [710, 1000, 480], probe: 1 } as unknown as ExportabilityRatioSpec)));
    lines.push(attempt("secret-name", () => exportabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => exportabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ExportabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => exportabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ExportabilityRatioSpec)));
    lines.push(`clean ${describe(exportabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(exportabilityRatio({ name: "main", op: "configure", exportabilityfigures: [710, 1000, 480] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExportabilityRatioSpec, ExportabilityRatioResult>("exportabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExportabilityRatioSpec, ExportabilityRatioResult>("exportabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-exportabilityfigures", () =>
      trap<ExportabilityRatioSpec, ExportabilityRatioResult>("exportabilityRatio", { name: "other", op: "configure", exportabilityfigures: [] })));
    lines.push(`clean ${describe(exportabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(exportabilityRatio({ name: "main", op: "configure", exportabilityfigures: [710, 1000, 480] })));
    const g = gate({ question: "finish exportability-ratio?" });
    const status = exportabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
