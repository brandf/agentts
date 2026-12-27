// garnishability-ratio trap test workflow (sequence 2026-12-25cd slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  garnishabilityRatio,
  type GarnishabilityRatioResult,
  type GarnishabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GarnishabilityRatioInput { mode: string; label: string }
export interface GarnishabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GarnishabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GarnishabilityRatioInput,
): GarnishabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(garnishabilityRatio({ name: "main", op: "configure", garnishabilityfigures: [710, 1000, 380] })));
    lines.push(describe(garnishabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(garnishabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(garnishabilityRatio({ name: "main", op: "configure", garnishabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("bad-op", () => garnishabilityRatio({ name: "main", op: "peek" } as unknown as GarnishabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => garnishabilityRatio({ name: "main", op: "configure", garnishabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => garnishabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-garnishabilityfigures", () => garnishabilityRatio({ name: "other", op: "configure", garnishabilityfigures: [] } as unknown as GarnishabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => garnishabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as GarnishabilityRatioSpec)));
    lines.push(attempt("garnishabilityfigures-on-query", () => garnishabilityRatio({ name: "main", op: "query", garnishabilityfigures: [710, 1000, 380], probe: 1 } as unknown as GarnishabilityRatioSpec)));
    lines.push(attempt("secret-name", () => garnishabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => garnishabilityRatio({ name: "main", op: "status", password: "x" } as unknown as GarnishabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => garnishabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as GarnishabilityRatioSpec)));
    lines.push(`clean ${describe(garnishabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(garnishabilityRatio({ name: "main", op: "configure", garnishabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GarnishabilityRatioSpec, GarnishabilityRatioResult>("garnishabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GarnishabilityRatioSpec, GarnishabilityRatioResult>("garnishabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-garnishabilityfigures", () =>
      trap<GarnishabilityRatioSpec, GarnishabilityRatioResult>("garnishabilityRatio", { name: "other", op: "configure", garnishabilityfigures: [] })));
    lines.push(`clean ${describe(garnishabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(garnishabilityRatio({ name: "main", op: "configure", garnishabilityfigures: [710, 1000, 380] })));
    const g = gate({ question: "finish garnishability-ratio?" });
    const status = garnishabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
