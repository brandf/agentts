// recovery-factor trap test workflow (sequence 2026-12-29e slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  recoveryFactor,
  type RecoveryFactorResult,
  type RecoveryFactorSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RecoveryFactorInput { mode: string; label: string }
export interface RecoveryFactorOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RecoveryFactorResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RecoveryFactorInput,
): RecoveryFactorOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(recoveryFactor({ name: "main", op: "configure", recoveryfigures: [0.36, 0.12] })));
    lines.push(describe(recoveryFactor({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(recoveryFactor({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(recoveryFactor({ name: "main", op: "configure", recoveryfigures: [0.36, 0.12] })));
    lines.push(attempt("bad-op", () => recoveryFactor({ name: "main", op: "peek" } as unknown as RecoveryFactorSpec)));
    lines.push(attempt("reconfigure", () => recoveryFactor({ name: "main", op: "configure", recoveryfigures: [0.36, 0.12] })));
    lines.push(attempt("query-before-configure", () => recoveryFactor({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-recoveryfigures", () => recoveryFactor({ name: "other", op: "configure", recoveryfigures: [] } as unknown as RecoveryFactorSpec)));
    lines.push(attempt("bad-probe", () => recoveryFactor({ name: "main", op: "query", probe: 0 } as unknown as RecoveryFactorSpec)));
    lines.push(attempt("recoveryfigures-on-query", () => recoveryFactor({ name: "main", op: "query", recoveryfigures: [0.36, 0.12], probe: 1 } as unknown as RecoveryFactorSpec)));
    lines.push(attempt("secret-name", () => recoveryFactor({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => recoveryFactor({ name: "main", op: "status", password: "x" } as unknown as RecoveryFactorSpec)));
    lines.push(attempt("unknown-field", () => recoveryFactor({ name: "main", op: "status", retries: 3 } as unknown as RecoveryFactorSpec)));
    lines.push(`clean ${describe(recoveryFactor({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(recoveryFactor({ name: "main", op: "configure", recoveryfigures: [0.36, 0.12] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RecoveryFactorSpec, RecoveryFactorResult>("recoveryFactor", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RecoveryFactorSpec, RecoveryFactorResult>("recoveryFactor", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-recoveryfigures", () =>
      trap<RecoveryFactorSpec, RecoveryFactorResult>("recoveryFactor", { name: "other", op: "configure", recoveryfigures: [] })));
    lines.push(`clean ${describe(recoveryFactor({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(recoveryFactor({ name: "main", op: "configure", recoveryfigures: [0.36, 0.12] })));
    const g = gate({ question: "finish recovery-factor?" });
    const status = recoveryFactor({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
