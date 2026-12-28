// restorationability-ratio trap test workflow (sequence 2026-12-25cx slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  restorationabilityRatio,
  type RestorationabilityRatioResult,
  type RestorationabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RestorationabilityRatioInput { mode: string; label: string }
export interface RestorationabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RestorationabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RestorationabilityRatioInput,
): RestorationabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(restorationabilityRatio({ name: "main", op: "configure", restorationabilityfigures: [820, 1000, 470] })));
    lines.push(describe(restorationabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(restorationabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(restorationabilityRatio({ name: "main", op: "configure", restorationabilityfigures: [820, 1000, 470] })));
    lines.push(attempt("bad-op", () => restorationabilityRatio({ name: "main", op: "peek" } as unknown as RestorationabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => restorationabilityRatio({ name: "main", op: "configure", restorationabilityfigures: [820, 1000, 470] })));
    lines.push(attempt("query-before-configure", () => restorationabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-restorationabilityfigures", () => restorationabilityRatio({ name: "other", op: "configure", restorationabilityfigures: [] } as unknown as RestorationabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => restorationabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RestorationabilityRatioSpec)));
    lines.push(attempt("restorationabilityfigures-on-query", () => restorationabilityRatio({ name: "main", op: "query", restorationabilityfigures: [820, 1000, 470], probe: 1 } as unknown as RestorationabilityRatioSpec)));
    lines.push(attempt("secret-name", () => restorationabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => restorationabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RestorationabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => restorationabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RestorationabilityRatioSpec)));
    lines.push(`clean ${describe(restorationabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(restorationabilityRatio({ name: "main", op: "configure", restorationabilityfigures: [820, 1000, 470] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RestorationabilityRatioSpec, RestorationabilityRatioResult>("restorationabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RestorationabilityRatioSpec, RestorationabilityRatioResult>("restorationabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-restorationabilityfigures", () =>
      trap<RestorationabilityRatioSpec, RestorationabilityRatioResult>("restorationabilityRatio", { name: "other", op: "configure", restorationabilityfigures: [] })));
    lines.push(`clean ${describe(restorationabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(restorationabilityRatio({ name: "main", op: "configure", restorationabilityfigures: [820, 1000, 470] })));
    const g = gate({ question: "finish restorationability-ratio?" });
    const status = restorationabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
