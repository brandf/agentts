// restartability-ratio trap test workflow (sequence 2026-12-25be slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  restartabilityRatio,
  type RestartabilityRatioResult,
  type RestartabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RestartabilityRatioInput { mode: string; label: string }
export interface RestartabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RestartabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RestartabilityRatioInput,
): RestartabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(restartabilityRatio({ name: "main", op: "configure", restartabilityfigures: [880, 1000, 740] })));
    lines.push(describe(restartabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(restartabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(restartabilityRatio({ name: "main", op: "configure", restartabilityfigures: [880, 1000, 740] })));
    lines.push(attempt("bad-op", () => restartabilityRatio({ name: "main", op: "peek" } as unknown as RestartabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => restartabilityRatio({ name: "main", op: "configure", restartabilityfigures: [880, 1000, 740] })));
    lines.push(attempt("query-before-configure", () => restartabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-restartabilityfigures", () => restartabilityRatio({ name: "other", op: "configure", restartabilityfigures: [] } as unknown as RestartabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => restartabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RestartabilityRatioSpec)));
    lines.push(attempt("restartabilityfigures-on-query", () => restartabilityRatio({ name: "main", op: "query", restartabilityfigures: [880, 1000, 740], probe: 1 } as unknown as RestartabilityRatioSpec)));
    lines.push(attempt("secret-name", () => restartabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => restartabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RestartabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => restartabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RestartabilityRatioSpec)));
    lines.push(`clean ${describe(restartabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(restartabilityRatio({ name: "main", op: "configure", restartabilityfigures: [880, 1000, 740] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RestartabilityRatioSpec, RestartabilityRatioResult>("restartabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RestartabilityRatioSpec, RestartabilityRatioResult>("restartabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-restartabilityfigures", () =>
      trap<RestartabilityRatioSpec, RestartabilityRatioResult>("restartabilityRatio", { name: "other", op: "configure", restartabilityfigures: [] })));
    lines.push(`clean ${describe(restartabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(restartabilityRatio({ name: "main", op: "configure", restartabilityfigures: [880, 1000, 740] })));
    const g = gate({ question: "finish restartability-ratio?" });
    const status = restartabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
