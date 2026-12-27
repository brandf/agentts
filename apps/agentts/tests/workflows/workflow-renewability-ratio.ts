// renewability-ratio trap test workflow (sequence 2026-12-25ci slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  renewabilityRatio,
  type RenewabilityRatioResult,
  type RenewabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RenewabilityRatioInput { mode: string; label: string }
export interface RenewabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RenewabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RenewabilityRatioInput,
): RenewabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(renewabilityRatio({ name: "main", op: "configure", renewabilityfigures: [930, 1000, 720] })));
    lines.push(describe(renewabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(renewabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(renewabilityRatio({ name: "main", op: "configure", renewabilityfigures: [930, 1000, 720] })));
    lines.push(attempt("bad-op", () => renewabilityRatio({ name: "main", op: "peek" } as unknown as RenewabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => renewabilityRatio({ name: "main", op: "configure", renewabilityfigures: [930, 1000, 720] })));
    lines.push(attempt("query-before-configure", () => renewabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-renewabilityfigures", () => renewabilityRatio({ name: "other", op: "configure", renewabilityfigures: [] } as unknown as RenewabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => renewabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RenewabilityRatioSpec)));
    lines.push(attempt("renewabilityfigures-on-query", () => renewabilityRatio({ name: "main", op: "query", renewabilityfigures: [930, 1000, 720], probe: 1 } as unknown as RenewabilityRatioSpec)));
    lines.push(attempt("secret-name", () => renewabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => renewabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RenewabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => renewabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RenewabilityRatioSpec)));
    lines.push(`clean ${describe(renewabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(renewabilityRatio({ name: "main", op: "configure", renewabilityfigures: [930, 1000, 720] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RenewabilityRatioSpec, RenewabilityRatioResult>("renewabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RenewabilityRatioSpec, RenewabilityRatioResult>("renewabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-renewabilityfigures", () =>
      trap<RenewabilityRatioSpec, RenewabilityRatioResult>("renewabilityRatio", { name: "other", op: "configure", renewabilityfigures: [] })));
    lines.push(`clean ${describe(renewabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(renewabilityRatio({ name: "main", op: "configure", renewabilityfigures: [930, 1000, 720] })));
    const g = gate({ question: "finish renewability-ratio?" });
    const status = renewabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
