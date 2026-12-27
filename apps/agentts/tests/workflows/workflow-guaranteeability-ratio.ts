// guaranteeability-ratio trap test workflow (sequence 2026-12-25cg slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  guaranteeabilityRatio,
  type GuaranteeabilityRatioResult,
  type GuaranteeabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GuaranteeabilityRatioInput { mode: string; label: string }
export interface GuaranteeabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GuaranteeabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GuaranteeabilityRatioInput,
): GuaranteeabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(guaranteeabilityRatio({ name: "main", op: "configure", guaranteeabilityfigures: [920, 1000, 660] })));
    lines.push(describe(guaranteeabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(guaranteeabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(guaranteeabilityRatio({ name: "main", op: "configure", guaranteeabilityfigures: [920, 1000, 660] })));
    lines.push(attempt("bad-op", () => guaranteeabilityRatio({ name: "main", op: "peek" } as unknown as GuaranteeabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => guaranteeabilityRatio({ name: "main", op: "configure", guaranteeabilityfigures: [920, 1000, 660] })));
    lines.push(attempt("query-before-configure", () => guaranteeabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-guaranteeabilityfigures", () => guaranteeabilityRatio({ name: "other", op: "configure", guaranteeabilityfigures: [] } as unknown as GuaranteeabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => guaranteeabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as GuaranteeabilityRatioSpec)));
    lines.push(attempt("guaranteeabilityfigures-on-query", () => guaranteeabilityRatio({ name: "main", op: "query", guaranteeabilityfigures: [920, 1000, 660], probe: 1 } as unknown as GuaranteeabilityRatioSpec)));
    lines.push(attempt("secret-name", () => guaranteeabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => guaranteeabilityRatio({ name: "main", op: "status", password: "x" } as unknown as GuaranteeabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => guaranteeabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as GuaranteeabilityRatioSpec)));
    lines.push(`clean ${describe(guaranteeabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(guaranteeabilityRatio({ name: "main", op: "configure", guaranteeabilityfigures: [920, 1000, 660] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GuaranteeabilityRatioSpec, GuaranteeabilityRatioResult>("guaranteeabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GuaranteeabilityRatioSpec, GuaranteeabilityRatioResult>("guaranteeabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-guaranteeabilityfigures", () =>
      trap<GuaranteeabilityRatioSpec, GuaranteeabilityRatioResult>("guaranteeabilityRatio", { name: "other", op: "configure", guaranteeabilityfigures: [] })));
    lines.push(`clean ${describe(guaranteeabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(guaranteeabilityRatio({ name: "main", op: "configure", guaranteeabilityfigures: [920, 1000, 660] })));
    const g = gate({ question: "finish guaranteeability-ratio?" });
    const status = guaranteeabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
