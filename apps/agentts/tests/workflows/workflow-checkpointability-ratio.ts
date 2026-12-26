// checkpointability-ratio trap test workflow (sequence 2026-12-25bf slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  checkpointabilityRatio,
  type CheckpointabilityRatioResult,
  type CheckpointabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CheckpointabilityRatioInput { mode: string; label: string }
export interface CheckpointabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CheckpointabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CheckpointabilityRatioInput,
): CheckpointabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(checkpointabilityRatio({ name: "main", op: "configure", checkpointabilityfigures: [890, 1000, 760] })));
    lines.push(describe(checkpointabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(checkpointabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(checkpointabilityRatio({ name: "main", op: "configure", checkpointabilityfigures: [890, 1000, 760] })));
    lines.push(attempt("bad-op", () => checkpointabilityRatio({ name: "main", op: "peek" } as unknown as CheckpointabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => checkpointabilityRatio({ name: "main", op: "configure", checkpointabilityfigures: [890, 1000, 760] })));
    lines.push(attempt("query-before-configure", () => checkpointabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-checkpointabilityfigures", () => checkpointabilityRatio({ name: "other", op: "configure", checkpointabilityfigures: [] } as unknown as CheckpointabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => checkpointabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CheckpointabilityRatioSpec)));
    lines.push(attempt("checkpointabilityfigures-on-query", () => checkpointabilityRatio({ name: "main", op: "query", checkpointabilityfigures: [890, 1000, 760], probe: 1 } as unknown as CheckpointabilityRatioSpec)));
    lines.push(attempt("secret-name", () => checkpointabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => checkpointabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CheckpointabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => checkpointabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CheckpointabilityRatioSpec)));
    lines.push(`clean ${describe(checkpointabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(checkpointabilityRatio({ name: "main", op: "configure", checkpointabilityfigures: [890, 1000, 760] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CheckpointabilityRatioSpec, CheckpointabilityRatioResult>("checkpointabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CheckpointabilityRatioSpec, CheckpointabilityRatioResult>("checkpointabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-checkpointabilityfigures", () =>
      trap<CheckpointabilityRatioSpec, CheckpointabilityRatioResult>("checkpointabilityRatio", { name: "other", op: "configure", checkpointabilityfigures: [] })));
    lines.push(`clean ${describe(checkpointabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(checkpointabilityRatio({ name: "main", op: "configure", checkpointabilityfigures: [890, 1000, 760] })));
    const g = gate({ question: "finish checkpointability-ratio?" });
    const status = checkpointabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
