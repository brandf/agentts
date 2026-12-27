// backupability-ratio trap test workflow (sequence 2026-12-25br slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  backupabilityRatio,
  type BackupabilityRatioResult,
  type BackupabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BackupabilityRatioInput { mode: string; label: string }
export interface BackupabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BackupabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BackupabilityRatioInput,
): BackupabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(backupabilityRatio({ name: "main", op: "configure", backupabilityfigures: [880, 1000, 540] })));
    lines.push(describe(backupabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(backupabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(backupabilityRatio({ name: "main", op: "configure", backupabilityfigures: [880, 1000, 540] })));
    lines.push(attempt("bad-op", () => backupabilityRatio({ name: "main", op: "peek" } as unknown as BackupabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => backupabilityRatio({ name: "main", op: "configure", backupabilityfigures: [880, 1000, 540] })));
    lines.push(attempt("query-before-configure", () => backupabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-backupabilityfigures", () => backupabilityRatio({ name: "other", op: "configure", backupabilityfigures: [] } as unknown as BackupabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => backupabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BackupabilityRatioSpec)));
    lines.push(attempt("backupabilityfigures-on-query", () => backupabilityRatio({ name: "main", op: "query", backupabilityfigures: [880, 1000, 540], probe: 1 } as unknown as BackupabilityRatioSpec)));
    lines.push(attempt("secret-name", () => backupabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => backupabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BackupabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => backupabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BackupabilityRatioSpec)));
    lines.push(`clean ${describe(backupabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(backupabilityRatio({ name: "main", op: "configure", backupabilityfigures: [880, 1000, 540] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BackupabilityRatioSpec, BackupabilityRatioResult>("backupabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BackupabilityRatioSpec, BackupabilityRatioResult>("backupabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-backupabilityfigures", () =>
      trap<BackupabilityRatioSpec, BackupabilityRatioResult>("backupabilityRatio", { name: "other", op: "configure", backupabilityfigures: [] })));
    lines.push(`clean ${describe(backupabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(backupabilityRatio({ name: "main", op: "configure", backupabilityfigures: [880, 1000, 540] })));
    const g = gate({ question: "finish backupability-ratio?" });
    const status = backupabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
