// casa-ratio trap test workflow (sequence 2026-12-25ao slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  casaRatio,
  type CasaRatioResult,
  type CasaRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CasaRatioInput { mode: string; label: string }
export interface CasaRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CasaRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CasaRatioInput,
): CasaRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(casaRatio({ name: "main", op: "configure", casafigures: [420, 1000, 260] })));
    lines.push(describe(casaRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(casaRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(casaRatio({ name: "main", op: "configure", casafigures: [420, 1000, 260] })));
    lines.push(attempt("bad-op", () => casaRatio({ name: "main", op: "peek" } as unknown as CasaRatioSpec)));
    lines.push(attempt("reconfigure", () => casaRatio({ name: "main", op: "configure", casafigures: [420, 1000, 260] })));
    lines.push(attempt("query-before-configure", () => casaRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-casafigures", () => casaRatio({ name: "other", op: "configure", casafigures: [] } as unknown as CasaRatioSpec)));
    lines.push(attempt("bad-probe", () => casaRatio({ name: "main", op: "query", probe: 0 } as unknown as CasaRatioSpec)));
    lines.push(attempt("casafigures-on-query", () => casaRatio({ name: "main", op: "query", casafigures: [420, 1000, 260], probe: 1 } as unknown as CasaRatioSpec)));
    lines.push(attempt("secret-name", () => casaRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => casaRatio({ name: "main", op: "status", password: "x" } as unknown as CasaRatioSpec)));
    lines.push(attempt("unknown-field", () => casaRatio({ name: "main", op: "status", retries: 3 } as unknown as CasaRatioSpec)));
    lines.push(`clean ${describe(casaRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(casaRatio({ name: "main", op: "configure", casafigures: [420, 1000, 260] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CasaRatioSpec, CasaRatioResult>("casaRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CasaRatioSpec, CasaRatioResult>("casaRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-casafigures", () =>
      trap<CasaRatioSpec, CasaRatioResult>("casaRatio", { name: "other", op: "configure", casafigures: [] })));
    lines.push(`clean ${describe(casaRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(casaRatio({ name: "main", op: "configure", casafigures: [420, 1000, 260] })));
    const g = gate({ question: "finish casa-ratio?" });
    const status = casaRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
