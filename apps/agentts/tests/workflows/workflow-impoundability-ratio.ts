// impoundability-ratio trap test workflow (sequence 2026-12-25ce slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  impoundabilityRatio,
  type ImpoundabilityRatioResult,
  type ImpoundabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ImpoundabilityRatioInput { mode: string; label: string }
export interface ImpoundabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ImpoundabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ImpoundabilityRatioInput,
): ImpoundabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(impoundabilityRatio({ name: "main", op: "configure", impoundabilityfigures: [730, 1000, 390] })));
    lines.push(describe(impoundabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(impoundabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(impoundabilityRatio({ name: "main", op: "configure", impoundabilityfigures: [730, 1000, 390] })));
    lines.push(attempt("bad-op", () => impoundabilityRatio({ name: "main", op: "peek" } as unknown as ImpoundabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => impoundabilityRatio({ name: "main", op: "configure", impoundabilityfigures: [730, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => impoundabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-impoundabilityfigures", () => impoundabilityRatio({ name: "other", op: "configure", impoundabilityfigures: [] } as unknown as ImpoundabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => impoundabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ImpoundabilityRatioSpec)));
    lines.push(attempt("impoundabilityfigures-on-query", () => impoundabilityRatio({ name: "main", op: "query", impoundabilityfigures: [730, 1000, 390], probe: 1 } as unknown as ImpoundabilityRatioSpec)));
    lines.push(attempt("secret-name", () => impoundabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => impoundabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ImpoundabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => impoundabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ImpoundabilityRatioSpec)));
    lines.push(`clean ${describe(impoundabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(impoundabilityRatio({ name: "main", op: "configure", impoundabilityfigures: [730, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ImpoundabilityRatioSpec, ImpoundabilityRatioResult>("impoundabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ImpoundabilityRatioSpec, ImpoundabilityRatioResult>("impoundabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-impoundabilityfigures", () =>
      trap<ImpoundabilityRatioSpec, ImpoundabilityRatioResult>("impoundabilityRatio", { name: "other", op: "configure", impoundabilityfigures: [] })));
    lines.push(`clean ${describe(impoundabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(impoundabilityRatio({ name: "main", op: "configure", impoundabilityfigures: [730, 1000, 390] })));
    const g = gate({ question: "finish impoundability-ratio?" });
    const status = impoundabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
