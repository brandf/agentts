// capital-adequacy-ratio trap test workflow (sequence 2026-12-25al slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  capitalAdequacyRatio,
  type CapitalAdequacyRatioResult,
  type CapitalAdequacyRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CapitalAdequacyRatioInput { mode: string; label: string }
export interface CapitalAdequacyRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CapitalAdequacyRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CapitalAdequacyRatioInput,
): CapitalAdequacyRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(capitalAdequacyRatio({ name: "main", op: "configure", carfigures: [120, 1000, 60] })));
    lines.push(describe(capitalAdequacyRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(capitalAdequacyRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(capitalAdequacyRatio({ name: "main", op: "configure", carfigures: [120, 1000, 60] })));
    lines.push(attempt("bad-op", () => capitalAdequacyRatio({ name: "main", op: "peek" } as unknown as CapitalAdequacyRatioSpec)));
    lines.push(attempt("reconfigure", () => capitalAdequacyRatio({ name: "main", op: "configure", carfigures: [120, 1000, 60] })));
    lines.push(attempt("query-before-configure", () => capitalAdequacyRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-carfigures", () => capitalAdequacyRatio({ name: "other", op: "configure", carfigures: [] } as unknown as CapitalAdequacyRatioSpec)));
    lines.push(attempt("bad-probe", () => capitalAdequacyRatio({ name: "main", op: "query", probe: 0 } as unknown as CapitalAdequacyRatioSpec)));
    lines.push(attempt("carfigures-on-query", () => capitalAdequacyRatio({ name: "main", op: "query", carfigures: [120, 1000, 60], probe: 1 } as unknown as CapitalAdequacyRatioSpec)));
    lines.push(attempt("secret-name", () => capitalAdequacyRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => capitalAdequacyRatio({ name: "main", op: "status", password: "x" } as unknown as CapitalAdequacyRatioSpec)));
    lines.push(attempt("unknown-field", () => capitalAdequacyRatio({ name: "main", op: "status", retries: 3 } as unknown as CapitalAdequacyRatioSpec)));
    lines.push(`clean ${describe(capitalAdequacyRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(capitalAdequacyRatio({ name: "main", op: "configure", carfigures: [120, 1000, 60] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CapitalAdequacyRatioSpec, CapitalAdequacyRatioResult>("capitalAdequacyRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CapitalAdequacyRatioSpec, CapitalAdequacyRatioResult>("capitalAdequacyRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-carfigures", () =>
      trap<CapitalAdequacyRatioSpec, CapitalAdequacyRatioResult>("capitalAdequacyRatio", { name: "other", op: "configure", carfigures: [] })));
    lines.push(`clean ${describe(capitalAdequacyRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(capitalAdequacyRatio({ name: "main", op: "configure", carfigures: [120, 1000, 60] })));
    const g = gate({ question: "finish capital-adequacy-ratio?" });
    const status = capitalAdequacyRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
