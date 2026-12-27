// shutdownability-ratio trap test workflow (sequence 2026-12-25bz slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  shutdownabilityRatio,
  type ShutdownabilityRatioResult,
  type ShutdownabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ShutdownabilityRatioInput { mode: string; label: string }
export interface ShutdownabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ShutdownabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ShutdownabilityRatioInput,
): ShutdownabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(shutdownabilityRatio({ name: "main", op: "configure", shutdownabilityfigures: [850, 1000, 570] })));
    lines.push(describe(shutdownabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(shutdownabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(shutdownabilityRatio({ name: "main", op: "configure", shutdownabilityfigures: [850, 1000, 570] })));
    lines.push(attempt("bad-op", () => shutdownabilityRatio({ name: "main", op: "peek" } as unknown as ShutdownabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => shutdownabilityRatio({ name: "main", op: "configure", shutdownabilityfigures: [850, 1000, 570] })));
    lines.push(attempt("query-before-configure", () => shutdownabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-shutdownabilityfigures", () => shutdownabilityRatio({ name: "other", op: "configure", shutdownabilityfigures: [] } as unknown as ShutdownabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => shutdownabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ShutdownabilityRatioSpec)));
    lines.push(attempt("shutdownabilityfigures-on-query", () => shutdownabilityRatio({ name: "main", op: "query", shutdownabilityfigures: [850, 1000, 570], probe: 1 } as unknown as ShutdownabilityRatioSpec)));
    lines.push(attempt("secret-name", () => shutdownabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => shutdownabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ShutdownabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => shutdownabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ShutdownabilityRatioSpec)));
    lines.push(`clean ${describe(shutdownabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(shutdownabilityRatio({ name: "main", op: "configure", shutdownabilityfigures: [850, 1000, 570] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ShutdownabilityRatioSpec, ShutdownabilityRatioResult>("shutdownabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ShutdownabilityRatioSpec, ShutdownabilityRatioResult>("shutdownabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-shutdownabilityfigures", () =>
      trap<ShutdownabilityRatioSpec, ShutdownabilityRatioResult>("shutdownabilityRatio", { name: "other", op: "configure", shutdownabilityfigures: [] })));
    lines.push(`clean ${describe(shutdownabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(shutdownabilityRatio({ name: "main", op: "configure", shutdownabilityfigures: [850, 1000, 570] })));
    const g = gate({ question: "finish shutdownability-ratio?" });
    const status = shutdownabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
