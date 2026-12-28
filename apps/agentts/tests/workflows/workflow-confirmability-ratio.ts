// confirmability-ratio trap test workflow (sequence 2026-12-25co slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  confirmabilityRatio,
  type ConfirmabilityRatioResult,
  type ConfirmabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConfirmabilityRatioInput { mode: string; label: string }
export interface ConfirmabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ConfirmabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ConfirmabilityRatioInput,
): ConfirmabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(confirmabilityRatio({ name: "main", op: "configure", confirmabilityfigures: [830, 1000, 520] })));
    lines.push(describe(confirmabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(confirmabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(confirmabilityRatio({ name: "main", op: "configure", confirmabilityfigures: [830, 1000, 520] })));
    lines.push(attempt("bad-op", () => confirmabilityRatio({ name: "main", op: "peek" } as unknown as ConfirmabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => confirmabilityRatio({ name: "main", op: "configure", confirmabilityfigures: [830, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => confirmabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-confirmabilityfigures", () => confirmabilityRatio({ name: "other", op: "configure", confirmabilityfigures: [] } as unknown as ConfirmabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => confirmabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ConfirmabilityRatioSpec)));
    lines.push(attempt("confirmabilityfigures-on-query", () => confirmabilityRatio({ name: "main", op: "query", confirmabilityfigures: [830, 1000, 520], probe: 1 } as unknown as ConfirmabilityRatioSpec)));
    lines.push(attempt("secret-name", () => confirmabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => confirmabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ConfirmabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => confirmabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ConfirmabilityRatioSpec)));
    lines.push(`clean ${describe(confirmabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(confirmabilityRatio({ name: "main", op: "configure", confirmabilityfigures: [830, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ConfirmabilityRatioSpec, ConfirmabilityRatioResult>("confirmabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConfirmabilityRatioSpec, ConfirmabilityRatioResult>("confirmabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-confirmabilityfigures", () =>
      trap<ConfirmabilityRatioSpec, ConfirmabilityRatioResult>("confirmabilityRatio", { name: "other", op: "configure", confirmabilityfigures: [] })));
    lines.push(`clean ${describe(confirmabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(confirmabilityRatio({ name: "main", op: "configure", confirmabilityfigures: [830, 1000, 520] })));
    const g = gate({ question: "finish confirmability-ratio?" });
    const status = confirmabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
