// depositability-ratio trap test workflow (sequence 2026-12-25cl slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  depositabilityRatio,
  type DepositabilityRatioResult,
  type DepositabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DepositabilityRatioInput { mode: string; label: string }
export interface DepositabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DepositabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DepositabilityRatioInput,
): DepositabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(depositabilityRatio({ name: "main", op: "configure", depositabilityfigures: [930, 1000, 700] })));
    lines.push(describe(depositabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(depositabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(depositabilityRatio({ name: "main", op: "configure", depositabilityfigures: [930, 1000, 700] })));
    lines.push(attempt("bad-op", () => depositabilityRatio({ name: "main", op: "peek" } as unknown as DepositabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => depositabilityRatio({ name: "main", op: "configure", depositabilityfigures: [930, 1000, 700] })));
    lines.push(attempt("query-before-configure", () => depositabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-depositabilityfigures", () => depositabilityRatio({ name: "other", op: "configure", depositabilityfigures: [] } as unknown as DepositabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => depositabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DepositabilityRatioSpec)));
    lines.push(attempt("depositabilityfigures-on-query", () => depositabilityRatio({ name: "main", op: "query", depositabilityfigures: [930, 1000, 700], probe: 1 } as unknown as DepositabilityRatioSpec)));
    lines.push(attempt("secret-name", () => depositabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => depositabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DepositabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => depositabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DepositabilityRatioSpec)));
    lines.push(`clean ${describe(depositabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(depositabilityRatio({ name: "main", op: "configure", depositabilityfigures: [930, 1000, 700] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DepositabilityRatioSpec, DepositabilityRatioResult>("depositabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DepositabilityRatioSpec, DepositabilityRatioResult>("depositabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-depositabilityfigures", () =>
      trap<DepositabilityRatioSpec, DepositabilityRatioResult>("depositabilityRatio", { name: "other", op: "configure", depositabilityfigures: [] })));
    lines.push(`clean ${describe(depositabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(depositabilityRatio({ name: "main", op: "configure", depositabilityfigures: [930, 1000, 700] })));
    const g = gate({ question: "finish depositability-ratio?" });
    const status = depositabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
