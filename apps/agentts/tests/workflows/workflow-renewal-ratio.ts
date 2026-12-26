// renewal-ratio trap test workflow (sequence 2026-12-25at slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  renewalRatio,
  type RenewalRatioResult,
  type RenewalRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RenewalRatioInput { mode: string; label: string }
export interface RenewalRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RenewalRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RenewalRatioInput,
): RenewalRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(renewalRatio({ name: "main", op: "configure", renewalfigures: [840, 1000, 700] })));
    lines.push(describe(renewalRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(renewalRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(renewalRatio({ name: "main", op: "configure", renewalfigures: [840, 1000, 700] })));
    lines.push(attempt("bad-op", () => renewalRatio({ name: "main", op: "peek" } as unknown as RenewalRatioSpec)));
    lines.push(attempt("reconfigure", () => renewalRatio({ name: "main", op: "configure", renewalfigures: [840, 1000, 700] })));
    lines.push(attempt("query-before-configure", () => renewalRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-renewalfigures", () => renewalRatio({ name: "other", op: "configure", renewalfigures: [] } as unknown as RenewalRatioSpec)));
    lines.push(attempt("bad-probe", () => renewalRatio({ name: "main", op: "query", probe: 0 } as unknown as RenewalRatioSpec)));
    lines.push(attempt("renewalfigures-on-query", () => renewalRatio({ name: "main", op: "query", renewalfigures: [840, 1000, 700], probe: 1 } as unknown as RenewalRatioSpec)));
    lines.push(attempt("secret-name", () => renewalRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => renewalRatio({ name: "main", op: "status", password: "x" } as unknown as RenewalRatioSpec)));
    lines.push(attempt("unknown-field", () => renewalRatio({ name: "main", op: "status", retries: 3 } as unknown as RenewalRatioSpec)));
    lines.push(`clean ${describe(renewalRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(renewalRatio({ name: "main", op: "configure", renewalfigures: [840, 1000, 700] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RenewalRatioSpec, RenewalRatioResult>("renewalRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RenewalRatioSpec, RenewalRatioResult>("renewalRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-renewalfigures", () =>
      trap<RenewalRatioSpec, RenewalRatioResult>("renewalRatio", { name: "other", op: "configure", renewalfigures: [] })));
    lines.push(`clean ${describe(renewalRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(renewalRatio({ name: "main", op: "configure", renewalfigures: [840, 1000, 700] })));
    const g = gate({ question: "finish renewal-ratio?" });
    const status = renewalRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
