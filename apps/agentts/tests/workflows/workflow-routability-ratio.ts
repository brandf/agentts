// routability-ratio trap test workflow (sequence 2026-12-25bv slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  routabilityRatio,
  type RoutabilityRatioResult,
  type RoutabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RoutabilityRatioInput { mode: string; label: string }
export interface RoutabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RoutabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RoutabilityRatioInput,
): RoutabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(routabilityRatio({ name: "main", op: "configure", routabilityfigures: [790, 1000, 460] })));
    lines.push(describe(routabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(routabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(routabilityRatio({ name: "main", op: "configure", routabilityfigures: [790, 1000, 460] })));
    lines.push(attempt("bad-op", () => routabilityRatio({ name: "main", op: "peek" } as unknown as RoutabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => routabilityRatio({ name: "main", op: "configure", routabilityfigures: [790, 1000, 460] })));
    lines.push(attempt("query-before-configure", () => routabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-routabilityfigures", () => routabilityRatio({ name: "other", op: "configure", routabilityfigures: [] } as unknown as RoutabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => routabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RoutabilityRatioSpec)));
    lines.push(attempt("routabilityfigures-on-query", () => routabilityRatio({ name: "main", op: "query", routabilityfigures: [790, 1000, 460], probe: 1 } as unknown as RoutabilityRatioSpec)));
    lines.push(attempt("secret-name", () => routabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => routabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RoutabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => routabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RoutabilityRatioSpec)));
    lines.push(`clean ${describe(routabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(routabilityRatio({ name: "main", op: "configure", routabilityfigures: [790, 1000, 460] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RoutabilityRatioSpec, RoutabilityRatioResult>("routabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RoutabilityRatioSpec, RoutabilityRatioResult>("routabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-routabilityfigures", () =>
      trap<RoutabilityRatioSpec, RoutabilityRatioResult>("routabilityRatio", { name: "other", op: "configure", routabilityfigures: [] })));
    lines.push(`clean ${describe(routabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(routabilityRatio({ name: "main", op: "configure", routabilityfigures: [790, 1000, 460] })));
    const g = gate({ question: "finish routability-ratio?" });
    const status = routabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
