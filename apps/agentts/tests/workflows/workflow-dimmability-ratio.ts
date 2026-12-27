// dimmability-ratio trap test workflow (sequence 2026-12-25bq slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dimmabilityRatio,
  type DimmabilityRatioResult,
  type DimmabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DimmabilityRatioInput { mode: string; label: string }
export interface DimmabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DimmabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DimmabilityRatioInput,
): DimmabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dimmabilityRatio({ name: "main", op: "configure", dimmabilityfigures: [840, 1000, 560] })));
    lines.push(describe(dimmabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(dimmabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dimmabilityRatio({ name: "main", op: "configure", dimmabilityfigures: [840, 1000, 560] })));
    lines.push(attempt("bad-op", () => dimmabilityRatio({ name: "main", op: "peek" } as unknown as DimmabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => dimmabilityRatio({ name: "main", op: "configure", dimmabilityfigures: [840, 1000, 560] })));
    lines.push(attempt("query-before-configure", () => dimmabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-dimmabilityfigures", () => dimmabilityRatio({ name: "other", op: "configure", dimmabilityfigures: [] } as unknown as DimmabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => dimmabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DimmabilityRatioSpec)));
    lines.push(attempt("dimmabilityfigures-on-query", () => dimmabilityRatio({ name: "main", op: "query", dimmabilityfigures: [840, 1000, 560], probe: 1 } as unknown as DimmabilityRatioSpec)));
    lines.push(attempt("secret-name", () => dimmabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dimmabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DimmabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => dimmabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DimmabilityRatioSpec)));
    lines.push(`clean ${describe(dimmabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dimmabilityRatio({ name: "main", op: "configure", dimmabilityfigures: [840, 1000, 560] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DimmabilityRatioSpec, DimmabilityRatioResult>("dimmabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DimmabilityRatioSpec, DimmabilityRatioResult>("dimmabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dimmabilityfigures", () =>
      trap<DimmabilityRatioSpec, DimmabilityRatioResult>("dimmabilityRatio", { name: "other", op: "configure", dimmabilityfigures: [] })));
    lines.push(`clean ${describe(dimmabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dimmabilityRatio({ name: "main", op: "configure", dimmabilityfigures: [840, 1000, 560] })));
    const g = gate({ question: "finish dimmability-ratio?" });
    const status = dimmabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
