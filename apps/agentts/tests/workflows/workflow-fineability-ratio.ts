// fineability-ratio trap test workflow (sequence 2026-12-25cv slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  fineabilityRatio,
  type FineabilityRatioResult,
  type FineabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FineabilityRatioInput { mode: string; label: string }
export interface FineabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FineabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FineabilityRatioInput,
): FineabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fineabilityRatio({ name: "main", op: "configure", fineabilityfigures: [640, 1000, 310] })));
    lines.push(describe(fineabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(fineabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fineabilityRatio({ name: "main", op: "configure", fineabilityfigures: [640, 1000, 310] })));
    lines.push(attempt("bad-op", () => fineabilityRatio({ name: "main", op: "peek" } as unknown as FineabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => fineabilityRatio({ name: "main", op: "configure", fineabilityfigures: [640, 1000, 310] })));
    lines.push(attempt("query-before-configure", () => fineabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-fineabilityfigures", () => fineabilityRatio({ name: "other", op: "configure", fineabilityfigures: [] } as unknown as FineabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => fineabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FineabilityRatioSpec)));
    lines.push(attempt("fineabilityfigures-on-query", () => fineabilityRatio({ name: "main", op: "query", fineabilityfigures: [640, 1000, 310], probe: 1 } as unknown as FineabilityRatioSpec)));
    lines.push(attempt("secret-name", () => fineabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => fineabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FineabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => fineabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FineabilityRatioSpec)));
    lines.push(`clean ${describe(fineabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fineabilityRatio({ name: "main", op: "configure", fineabilityfigures: [640, 1000, 310] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FineabilityRatioSpec, FineabilityRatioResult>("fineabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FineabilityRatioSpec, FineabilityRatioResult>("fineabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-fineabilityfigures", () =>
      trap<FineabilityRatioSpec, FineabilityRatioResult>("fineabilityRatio", { name: "other", op: "configure", fineabilityfigures: [] })));
    lines.push(`clean ${describe(fineabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fineabilityRatio({ name: "main", op: "configure", fineabilityfigures: [640, 1000, 310] })));
    const g = gate({ question: "finish fineability-ratio?" });
    const status = fineabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
