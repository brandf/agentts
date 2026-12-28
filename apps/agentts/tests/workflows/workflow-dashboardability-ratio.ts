// dashboardability-ratio trap test workflow (sequence 2026-12-25cr slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dashboardabilityRatio,
  type DashboardabilityRatioResult,
  type DashboardabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DashboardabilityRatioInput { mode: string; label: string }
export interface DashboardabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DashboardabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DashboardabilityRatioInput,
): DashboardabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dashboardabilityRatio({ name: "main", op: "configure", dashboardabilityfigures: [630, 1000, 380] })));
    lines.push(describe(dashboardabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(dashboardabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dashboardabilityRatio({ name: "main", op: "configure", dashboardabilityfigures: [630, 1000, 380] })));
    lines.push(attempt("bad-op", () => dashboardabilityRatio({ name: "main", op: "peek" } as unknown as DashboardabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => dashboardabilityRatio({ name: "main", op: "configure", dashboardabilityfigures: [630, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => dashboardabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-dashboardabilityfigures", () => dashboardabilityRatio({ name: "other", op: "configure", dashboardabilityfigures: [] } as unknown as DashboardabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => dashboardabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DashboardabilityRatioSpec)));
    lines.push(attempt("dashboardabilityfigures-on-query", () => dashboardabilityRatio({ name: "main", op: "query", dashboardabilityfigures: [630, 1000, 380], probe: 1 } as unknown as DashboardabilityRatioSpec)));
    lines.push(attempt("secret-name", () => dashboardabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dashboardabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DashboardabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => dashboardabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DashboardabilityRatioSpec)));
    lines.push(`clean ${describe(dashboardabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dashboardabilityRatio({ name: "main", op: "configure", dashboardabilityfigures: [630, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DashboardabilityRatioSpec, DashboardabilityRatioResult>("dashboardabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DashboardabilityRatioSpec, DashboardabilityRatioResult>("dashboardabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dashboardabilityfigures", () =>
      trap<DashboardabilityRatioSpec, DashboardabilityRatioResult>("dashboardabilityRatio", { name: "other", op: "configure", dashboardabilityfigures: [] })));
    lines.push(`clean ${describe(dashboardabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dashboardabilityRatio({ name: "main", op: "configure", dashboardabilityfigures: [630, 1000, 380] })));
    const g = gate({ question: "finish dashboardability-ratio?" });
    const status = dashboardabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
