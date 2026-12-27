// copyability-ratio trap test workflow (sequence 2026-12-25bq slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  copyabilityRatio,
  type CopyabilityRatioResult,
  type CopyabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CopyabilityRatioInput { mode: string; label: string }
export interface CopyabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CopyabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CopyabilityRatioInput,
): CopyabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(copyabilityRatio({ name: "main", op: "configure", copyabilityfigures: [910, 1000, 640] })));
    lines.push(describe(copyabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(copyabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(copyabilityRatio({ name: "main", op: "configure", copyabilityfigures: [910, 1000, 640] })));
    lines.push(attempt("bad-op", () => copyabilityRatio({ name: "main", op: "peek" } as unknown as CopyabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => copyabilityRatio({ name: "main", op: "configure", copyabilityfigures: [910, 1000, 640] })));
    lines.push(attempt("query-before-configure", () => copyabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-copyabilityfigures", () => copyabilityRatio({ name: "other", op: "configure", copyabilityfigures: [] } as unknown as CopyabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => copyabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CopyabilityRatioSpec)));
    lines.push(attempt("copyabilityfigures-on-query", () => copyabilityRatio({ name: "main", op: "query", copyabilityfigures: [910, 1000, 640], probe: 1 } as unknown as CopyabilityRatioSpec)));
    lines.push(attempt("secret-name", () => copyabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => copyabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CopyabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => copyabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CopyabilityRatioSpec)));
    lines.push(`clean ${describe(copyabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(copyabilityRatio({ name: "main", op: "configure", copyabilityfigures: [910, 1000, 640] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CopyabilityRatioSpec, CopyabilityRatioResult>("copyabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CopyabilityRatioSpec, CopyabilityRatioResult>("copyabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-copyabilityfigures", () =>
      trap<CopyabilityRatioSpec, CopyabilityRatioResult>("copyabilityRatio", { name: "other", op: "configure", copyabilityfigures: [] })));
    lines.push(`clean ${describe(copyabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(copyabilityRatio({ name: "main", op: "configure", copyabilityfigures: [910, 1000, 640] })));
    const g = gate({ question: "finish copyability-ratio?" });
    const status = copyabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
