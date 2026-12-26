// serviceability-ratio trap test workflow (sequence 2026-12-25bd slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  serviceabilityRatio,
  type ServiceabilityRatioResult,
  type ServiceabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ServiceabilityRatioInput { mode: string; label: string }
export interface ServiceabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ServiceabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ServiceabilityRatioInput,
): ServiceabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(serviceabilityRatio({ name: "main", op: "configure", serviceabilityfigures: [780, 1000, 610] })));
    lines.push(describe(serviceabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(serviceabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(serviceabilityRatio({ name: "main", op: "configure", serviceabilityfigures: [780, 1000, 610] })));
    lines.push(attempt("bad-op", () => serviceabilityRatio({ name: "main", op: "peek" } as unknown as ServiceabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => serviceabilityRatio({ name: "main", op: "configure", serviceabilityfigures: [780, 1000, 610] })));
    lines.push(attempt("query-before-configure", () => serviceabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-serviceabilityfigures", () => serviceabilityRatio({ name: "other", op: "configure", serviceabilityfigures: [] } as unknown as ServiceabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => serviceabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ServiceabilityRatioSpec)));
    lines.push(attempt("serviceabilityfigures-on-query", () => serviceabilityRatio({ name: "main", op: "query", serviceabilityfigures: [780, 1000, 610], probe: 1 } as unknown as ServiceabilityRatioSpec)));
    lines.push(attempt("secret-name", () => serviceabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => serviceabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ServiceabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => serviceabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ServiceabilityRatioSpec)));
    lines.push(`clean ${describe(serviceabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(serviceabilityRatio({ name: "main", op: "configure", serviceabilityfigures: [780, 1000, 610] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ServiceabilityRatioSpec, ServiceabilityRatioResult>("serviceabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ServiceabilityRatioSpec, ServiceabilityRatioResult>("serviceabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-serviceabilityfigures", () =>
      trap<ServiceabilityRatioSpec, ServiceabilityRatioResult>("serviceabilityRatio", { name: "other", op: "configure", serviceabilityfigures: [] })));
    lines.push(`clean ${describe(serviceabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(serviceabilityRatio({ name: "main", op: "configure", serviceabilityfigures: [780, 1000, 610] })));
    const g = gate({ question: "finish serviceability-ratio?" });
    const status = serviceabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
