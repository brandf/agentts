// upside-potential-ratio trap test workflow (sequence 2026-12-25ac slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  upsidePotentialRatio,
  type UpsidePotentialRatioResult,
  type UpsidePotentialRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UpsidePotentialRatioInput { mode: string; label: string }
export interface UpsidePotentialRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UpsidePotentialRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: UpsidePotentialRatioInput,
): UpsidePotentialRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(upsidePotentialRatio({ name: "main", op: "configure", potential: [0.15, 0.1, 0.04] })));
    lines.push(describe(upsidePotentialRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(upsidePotentialRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(upsidePotentialRatio({ name: "main", op: "configure", potential: [0.15, 0.1, 0.04] })));
    lines.push(attempt("bad-op", () => upsidePotentialRatio({ name: "main", op: "peek" } as unknown as UpsidePotentialRatioSpec)));
    lines.push(attempt("reconfigure", () => upsidePotentialRatio({ name: "main", op: "configure", potential: [0.15, 0.1, 0.04] })));
    lines.push(attempt("query-before-configure", () => upsidePotentialRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-potential", () => upsidePotentialRatio({ name: "other", op: "configure", potential: [] } as unknown as UpsidePotentialRatioSpec)));
    lines.push(attempt("bad-probe", () => upsidePotentialRatio({ name: "main", op: "query", probe: 0 } as unknown as UpsidePotentialRatioSpec)));
    lines.push(attempt("potential-on-query", () => upsidePotentialRatio({ name: "main", op: "query", potential: [0.15, 0.1, 0.04], probe: 1 } as unknown as UpsidePotentialRatioSpec)));
    lines.push(attempt("secret-name", () => upsidePotentialRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => upsidePotentialRatio({ name: "main", op: "status", password: "x" } as unknown as UpsidePotentialRatioSpec)));
    lines.push(attempt("unknown-field", () => upsidePotentialRatio({ name: "main", op: "status", retries: 3 } as unknown as UpsidePotentialRatioSpec)));
    lines.push(`clean ${describe(upsidePotentialRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(upsidePotentialRatio({ name: "main", op: "configure", potential: [0.15, 0.1, 0.04] })));
    lines.push(attempt("direct-garbage", () =>
      trap<UpsidePotentialRatioSpec, UpsidePotentialRatioResult>("upsidePotentialRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UpsidePotentialRatioSpec, UpsidePotentialRatioResult>("upsidePotentialRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-potential", () =>
      trap<UpsidePotentialRatioSpec, UpsidePotentialRatioResult>("upsidePotentialRatio", { name: "other", op: "configure", potential: [] })));
    lines.push(`clean ${describe(upsidePotentialRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(upsidePotentialRatio({ name: "main", op: "configure", potential: [0.15, 0.1, 0.04] })));
    const g = gate({ question: "finish upside-potential-ratio?" });
    const status = upsidePotentialRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
