// recovery-time-ratio trap test workflow (sequence 2026-12-29g slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  recoveryTimeRatio,
  type RecoveryTimeRatioResult,
  type RecoveryTimeRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RecoveryTimeRatioInput { mode: string; label: string }
export interface RecoveryTimeRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RecoveryTimeRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RecoveryTimeRatioInput,
): RecoveryTimeRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(recoveryTimeRatio({ name: "main", op: "configure", rectimefigures: [45, 30] })));
    lines.push(describe(recoveryTimeRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(recoveryTimeRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(recoveryTimeRatio({ name: "main", op: "configure", rectimefigures: [45, 30] })));
    lines.push(attempt("bad-op", () => recoveryTimeRatio({ name: "main", op: "peek" } as unknown as RecoveryTimeRatioSpec)));
    lines.push(attempt("reconfigure", () => recoveryTimeRatio({ name: "main", op: "configure", rectimefigures: [45, 30] })));
    lines.push(attempt("query-before-configure", () => recoveryTimeRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rectimefigures", () => recoveryTimeRatio({ name: "other", op: "configure", rectimefigures: [] } as unknown as RecoveryTimeRatioSpec)));
    lines.push(attempt("bad-probe", () => recoveryTimeRatio({ name: "main", op: "query", probe: 0 } as unknown as RecoveryTimeRatioSpec)));
    lines.push(attempt("rectimefigures-on-query", () => recoveryTimeRatio({ name: "main", op: "query", rectimefigures: [45, 30], probe: 1 } as unknown as RecoveryTimeRatioSpec)));
    lines.push(attempt("secret-name", () => recoveryTimeRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => recoveryTimeRatio({ name: "main", op: "status", password: "x" } as unknown as RecoveryTimeRatioSpec)));
    lines.push(attempt("unknown-field", () => recoveryTimeRatio({ name: "main", op: "status", retries: 3 } as unknown as RecoveryTimeRatioSpec)));
    lines.push(`clean ${describe(recoveryTimeRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(recoveryTimeRatio({ name: "main", op: "configure", rectimefigures: [45, 30] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RecoveryTimeRatioSpec, RecoveryTimeRatioResult>("recoveryTimeRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RecoveryTimeRatioSpec, RecoveryTimeRatioResult>("recoveryTimeRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rectimefigures", () =>
      trap<RecoveryTimeRatioSpec, RecoveryTimeRatioResult>("recoveryTimeRatio", { name: "other", op: "configure", rectimefigures: [] })));
    lines.push(`clean ${describe(recoveryTimeRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(recoveryTimeRatio({ name: "main", op: "configure", rectimefigures: [45, 30] })));
    const g = gate({ question: "finish recovery-time-ratio?" });
    const status = recoveryTimeRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
