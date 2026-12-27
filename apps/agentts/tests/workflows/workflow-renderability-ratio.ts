// renderability-ratio trap test workflow (sequence 2026-12-25bv slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  renderabilityRatio,
  type RenderabilityRatioResult,
  type RenderabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RenderabilityRatioInput { mode: string; label: string }
export interface RenderabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RenderabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RenderabilityRatioInput,
): RenderabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(renderabilityRatio({ name: "main", op: "configure", renderabilityfigures: [810, 1000, 530] })));
    lines.push(describe(renderabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(renderabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(renderabilityRatio({ name: "main", op: "configure", renderabilityfigures: [810, 1000, 530] })));
    lines.push(attempt("bad-op", () => renderabilityRatio({ name: "main", op: "peek" } as unknown as RenderabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => renderabilityRatio({ name: "main", op: "configure", renderabilityfigures: [810, 1000, 530] })));
    lines.push(attempt("query-before-configure", () => renderabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-renderabilityfigures", () => renderabilityRatio({ name: "other", op: "configure", renderabilityfigures: [] } as unknown as RenderabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => renderabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RenderabilityRatioSpec)));
    lines.push(attempt("renderabilityfigures-on-query", () => renderabilityRatio({ name: "main", op: "query", renderabilityfigures: [810, 1000, 530], probe: 1 } as unknown as RenderabilityRatioSpec)));
    lines.push(attempt("secret-name", () => renderabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => renderabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RenderabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => renderabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RenderabilityRatioSpec)));
    lines.push(`clean ${describe(renderabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(renderabilityRatio({ name: "main", op: "configure", renderabilityfigures: [810, 1000, 530] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RenderabilityRatioSpec, RenderabilityRatioResult>("renderabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RenderabilityRatioSpec, RenderabilityRatioResult>("renderabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-renderabilityfigures", () =>
      trap<RenderabilityRatioSpec, RenderabilityRatioResult>("renderabilityRatio", { name: "other", op: "configure", renderabilityfigures: [] })));
    lines.push(`clean ${describe(renderabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(renderabilityRatio({ name: "main", op: "configure", renderabilityfigures: [810, 1000, 530] })));
    const g = gate({ question: "finish renderability-ratio?" });
    const status = renderabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
