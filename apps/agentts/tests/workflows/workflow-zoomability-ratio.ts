// zoomability-ratio trap test workflow (sequence 2026-12-25bn slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  zoomabilityRatio,
  type ZoomabilityRatioResult,
  type ZoomabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ZoomabilityRatioInput { mode: string; label: string }
export interface ZoomabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ZoomabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ZoomabilityRatioInput,
): ZoomabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(zoomabilityRatio({ name: "main", op: "configure", zoomabilityfigures: [660, 1000, 410] })));
    lines.push(describe(zoomabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(zoomabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(zoomabilityRatio({ name: "main", op: "configure", zoomabilityfigures: [660, 1000, 410] })));
    lines.push(attempt("bad-op", () => zoomabilityRatio({ name: "main", op: "peek" } as unknown as ZoomabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => zoomabilityRatio({ name: "main", op: "configure", zoomabilityfigures: [660, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => zoomabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-zoomabilityfigures", () => zoomabilityRatio({ name: "other", op: "configure", zoomabilityfigures: [] } as unknown as ZoomabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => zoomabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ZoomabilityRatioSpec)));
    lines.push(attempt("zoomabilityfigures-on-query", () => zoomabilityRatio({ name: "main", op: "query", zoomabilityfigures: [660, 1000, 410], probe: 1 } as unknown as ZoomabilityRatioSpec)));
    lines.push(attempt("secret-name", () => zoomabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => zoomabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ZoomabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => zoomabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ZoomabilityRatioSpec)));
    lines.push(`clean ${describe(zoomabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(zoomabilityRatio({ name: "main", op: "configure", zoomabilityfigures: [660, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ZoomabilityRatioSpec, ZoomabilityRatioResult>("zoomabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ZoomabilityRatioSpec, ZoomabilityRatioResult>("zoomabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-zoomabilityfigures", () =>
      trap<ZoomabilityRatioSpec, ZoomabilityRatioResult>("zoomabilityRatio", { name: "other", op: "configure", zoomabilityfigures: [] })));
    lines.push(`clean ${describe(zoomabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(zoomabilityRatio({ name: "main", op: "configure", zoomabilityfigures: [660, 1000, 410] })));
    const g = gate({ question: "finish zoomability-ratio?" });
    const status = zoomabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
