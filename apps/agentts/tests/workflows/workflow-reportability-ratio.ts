// reportability-ratio trap test workflow (sequence 2026-12-25cr slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reportabilityRatio,
  type ReportabilityRatioResult,
  type ReportabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReportabilityRatioInput { mode: string; label: string }
export interface ReportabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReportabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReportabilityRatioInput,
): ReportabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reportabilityRatio({ name: "main", op: "configure", reportabilityfigures: [770, 1000, 490] })));
    lines.push(describe(reportabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reportabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reportabilityRatio({ name: "main", op: "configure", reportabilityfigures: [770, 1000, 490] })));
    lines.push(attempt("bad-op", () => reportabilityRatio({ name: "main", op: "peek" } as unknown as ReportabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => reportabilityRatio({ name: "main", op: "configure", reportabilityfigures: [770, 1000, 490] })));
    lines.push(attempt("query-before-configure", () => reportabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reportabilityfigures", () => reportabilityRatio({ name: "other", op: "configure", reportabilityfigures: [] } as unknown as ReportabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => reportabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ReportabilityRatioSpec)));
    lines.push(attempt("reportabilityfigures-on-query", () => reportabilityRatio({ name: "main", op: "query", reportabilityfigures: [770, 1000, 490], probe: 1 } as unknown as ReportabilityRatioSpec)));
    lines.push(attempt("secret-name", () => reportabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reportabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ReportabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => reportabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ReportabilityRatioSpec)));
    lines.push(`clean ${describe(reportabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reportabilityRatio({ name: "main", op: "configure", reportabilityfigures: [770, 1000, 490] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReportabilityRatioSpec, ReportabilityRatioResult>("reportabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReportabilityRatioSpec, ReportabilityRatioResult>("reportabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reportabilityfigures", () =>
      trap<ReportabilityRatioSpec, ReportabilityRatioResult>("reportabilityRatio", { name: "other", op: "configure", reportabilityfigures: [] })));
    lines.push(`clean ${describe(reportabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reportabilityRatio({ name: "main", op: "configure", reportabilityfigures: [770, 1000, 490] })));
    const g = gate({ question: "finish reportability-ratio?" });
    const status = reportabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
