// monitorability-ratio trap test workflow (sequence 2026-12-25bb slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  monitorabilityRatio,
  type MonitorabilityRatioResult,
  type MonitorabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MonitorabilityRatioInput { mode: string; label: string }
export interface MonitorabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MonitorabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MonitorabilityRatioInput,
): MonitorabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(monitorabilityRatio({ name: "main", op: "configure", monitorabilityfigures: [870, 1000, 760] })));
    lines.push(describe(monitorabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(monitorabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(monitorabilityRatio({ name: "main", op: "configure", monitorabilityfigures: [870, 1000, 760] })));
    lines.push(attempt("bad-op", () => monitorabilityRatio({ name: "main", op: "peek" } as unknown as MonitorabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => monitorabilityRatio({ name: "main", op: "configure", monitorabilityfigures: [870, 1000, 760] })));
    lines.push(attempt("query-before-configure", () => monitorabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-monitorabilityfigures", () => monitorabilityRatio({ name: "other", op: "configure", monitorabilityfigures: [] } as unknown as MonitorabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => monitorabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MonitorabilityRatioSpec)));
    lines.push(attempt("monitorabilityfigures-on-query", () => monitorabilityRatio({ name: "main", op: "query", monitorabilityfigures: [870, 1000, 760], probe: 1 } as unknown as MonitorabilityRatioSpec)));
    lines.push(attempt("secret-name", () => monitorabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => monitorabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MonitorabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => monitorabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MonitorabilityRatioSpec)));
    lines.push(`clean ${describe(monitorabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(monitorabilityRatio({ name: "main", op: "configure", monitorabilityfigures: [870, 1000, 760] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MonitorabilityRatioSpec, MonitorabilityRatioResult>("monitorabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MonitorabilityRatioSpec, MonitorabilityRatioResult>("monitorabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-monitorabilityfigures", () =>
      trap<MonitorabilityRatioSpec, MonitorabilityRatioResult>("monitorabilityRatio", { name: "other", op: "configure", monitorabilityfigures: [] })));
    lines.push(`clean ${describe(monitorabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(monitorabilityRatio({ name: "main", op: "configure", monitorabilityfigures: [870, 1000, 760] })));
    const g = gate({ question: "finish monitorability-ratio?" });
    const status = monitorabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
