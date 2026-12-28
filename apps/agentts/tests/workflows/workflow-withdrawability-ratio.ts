// withdrawability-ratio trap test workflow (sequence 2026-12-25cl slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  withdrawabilityRatio,
  type WithdrawabilityRatioResult,
  type WithdrawabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WithdrawabilityRatioInput { mode: string; label: string }
export interface WithdrawabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WithdrawabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WithdrawabilityRatioInput,
): WithdrawabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(withdrawabilityRatio({ name: "main", op: "configure", withdrawabilityfigures: [890, 1000, 630] })));
    lines.push(describe(withdrawabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(withdrawabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(withdrawabilityRatio({ name: "main", op: "configure", withdrawabilityfigures: [890, 1000, 630] })));
    lines.push(attempt("bad-op", () => withdrawabilityRatio({ name: "main", op: "peek" } as unknown as WithdrawabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => withdrawabilityRatio({ name: "main", op: "configure", withdrawabilityfigures: [890, 1000, 630] })));
    lines.push(attempt("query-before-configure", () => withdrawabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-withdrawabilityfigures", () => withdrawabilityRatio({ name: "other", op: "configure", withdrawabilityfigures: [] } as unknown as WithdrawabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => withdrawabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as WithdrawabilityRatioSpec)));
    lines.push(attempt("withdrawabilityfigures-on-query", () => withdrawabilityRatio({ name: "main", op: "query", withdrawabilityfigures: [890, 1000, 630], probe: 1 } as unknown as WithdrawabilityRatioSpec)));
    lines.push(attempt("secret-name", () => withdrawabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => withdrawabilityRatio({ name: "main", op: "status", password: "x" } as unknown as WithdrawabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => withdrawabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as WithdrawabilityRatioSpec)));
    lines.push(`clean ${describe(withdrawabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(withdrawabilityRatio({ name: "main", op: "configure", withdrawabilityfigures: [890, 1000, 630] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WithdrawabilityRatioSpec, WithdrawabilityRatioResult>("withdrawabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WithdrawabilityRatioSpec, WithdrawabilityRatioResult>("withdrawabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-withdrawabilityfigures", () =>
      trap<WithdrawabilityRatioSpec, WithdrawabilityRatioResult>("withdrawabilityRatio", { name: "other", op: "configure", withdrawabilityfigures: [] })));
    lines.push(`clean ${describe(withdrawabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(withdrawabilityRatio({ name: "main", op: "configure", withdrawabilityfigures: [890, 1000, 630] })));
    const g = gate({ question: "finish withdrawability-ratio?" });
    const status = withdrawabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
