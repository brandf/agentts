// syncability-ratio trap test workflow (sequence 2026-12-25br slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  syncabilityRatio,
  type SyncabilityRatioResult,
  type SyncabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SyncabilityRatioInput { mode: string; label: string }
export interface SyncabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SyncabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SyncabilityRatioInput,
): SyncabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(syncabilityRatio({ name: "main", op: "configure", syncabilityfigures: [740, 1000, 430] })));
    lines.push(describe(syncabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(syncabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(syncabilityRatio({ name: "main", op: "configure", syncabilityfigures: [740, 1000, 430] })));
    lines.push(attempt("bad-op", () => syncabilityRatio({ name: "main", op: "peek" } as unknown as SyncabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => syncabilityRatio({ name: "main", op: "configure", syncabilityfigures: [740, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => syncabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-syncabilityfigures", () => syncabilityRatio({ name: "other", op: "configure", syncabilityfigures: [] } as unknown as SyncabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => syncabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SyncabilityRatioSpec)));
    lines.push(attempt("syncabilityfigures-on-query", () => syncabilityRatio({ name: "main", op: "query", syncabilityfigures: [740, 1000, 430], probe: 1 } as unknown as SyncabilityRatioSpec)));
    lines.push(attempt("secret-name", () => syncabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => syncabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SyncabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => syncabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SyncabilityRatioSpec)));
    lines.push(`clean ${describe(syncabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(syncabilityRatio({ name: "main", op: "configure", syncabilityfigures: [740, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SyncabilityRatioSpec, SyncabilityRatioResult>("syncabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SyncabilityRatioSpec, SyncabilityRatioResult>("syncabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-syncabilityfigures", () =>
      trap<SyncabilityRatioSpec, SyncabilityRatioResult>("syncabilityRatio", { name: "other", op: "configure", syncabilityfigures: [] })));
    lines.push(`clean ${describe(syncabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(syncabilityRatio({ name: "main", op: "configure", syncabilityfigures: [740, 1000, 430] })));
    const g = gate({ question: "finish syncability-ratio?" });
    const status = syncabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
