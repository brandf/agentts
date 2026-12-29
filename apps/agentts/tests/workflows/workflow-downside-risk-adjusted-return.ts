// downside-risk-adjusted-return trap test workflow (sequence 2026-12-29e slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  downsideRiskAdjustedReturn,
  type DownsideRiskAdjustedReturnResult,
  type DownsideRiskAdjustedReturnSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DownsideRiskAdjustedReturnInput { mode: string; label: string }
export interface DownsideRiskAdjustedReturnOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DownsideRiskAdjustedReturnResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DownsideRiskAdjustedReturnInput,
): DownsideRiskAdjustedReturnOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(downsideRiskAdjustedReturn({ name: "main", op: "configure", downsideadjfigures: [0.18, 0.09] })));
    lines.push(describe(downsideRiskAdjustedReturn({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(downsideRiskAdjustedReturn({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(downsideRiskAdjustedReturn({ name: "main", op: "configure", downsideadjfigures: [0.18, 0.09] })));
    lines.push(attempt("bad-op", () => downsideRiskAdjustedReturn({ name: "main", op: "peek" } as unknown as DownsideRiskAdjustedReturnSpec)));
    lines.push(attempt("reconfigure", () => downsideRiskAdjustedReturn({ name: "main", op: "configure", downsideadjfigures: [0.18, 0.09] })));
    lines.push(attempt("query-before-configure", () => downsideRiskAdjustedReturn({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-downsideadjfigures", () => downsideRiskAdjustedReturn({ name: "other", op: "configure", downsideadjfigures: [] } as unknown as DownsideRiskAdjustedReturnSpec)));
    lines.push(attempt("bad-probe", () => downsideRiskAdjustedReturn({ name: "main", op: "query", probe: 0 } as unknown as DownsideRiskAdjustedReturnSpec)));
    lines.push(attempt("downsideadjfigures-on-query", () => downsideRiskAdjustedReturn({ name: "main", op: "query", downsideadjfigures: [0.18, 0.09], probe: 1 } as unknown as DownsideRiskAdjustedReturnSpec)));
    lines.push(attempt("secret-name", () => downsideRiskAdjustedReturn({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => downsideRiskAdjustedReturn({ name: "main", op: "status", password: "x" } as unknown as DownsideRiskAdjustedReturnSpec)));
    lines.push(attempt("unknown-field", () => downsideRiskAdjustedReturn({ name: "main", op: "status", retries: 3 } as unknown as DownsideRiskAdjustedReturnSpec)));
    lines.push(`clean ${describe(downsideRiskAdjustedReturn({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(downsideRiskAdjustedReturn({ name: "main", op: "configure", downsideadjfigures: [0.18, 0.09] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DownsideRiskAdjustedReturnSpec, DownsideRiskAdjustedReturnResult>("downsideRiskAdjustedReturn", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DownsideRiskAdjustedReturnSpec, DownsideRiskAdjustedReturnResult>("downsideRiskAdjustedReturn", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-downsideadjfigures", () =>
      trap<DownsideRiskAdjustedReturnSpec, DownsideRiskAdjustedReturnResult>("downsideRiskAdjustedReturn", { name: "other", op: "configure", downsideadjfigures: [] })));
    lines.push(`clean ${describe(downsideRiskAdjustedReturn({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(downsideRiskAdjustedReturn({ name: "main", op: "configure", downsideadjfigures: [0.18, 0.09] })));
    const g = gate({ question: "finish downside-risk-adjusted-return?" });
    const status = downsideRiskAdjustedReturn({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
