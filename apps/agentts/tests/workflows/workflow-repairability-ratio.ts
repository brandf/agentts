// repairability-ratio trap test workflow (sequence 2026-12-25cy slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  repairabilityRatio,
  type RepairabilityRatioResult,
  type RepairabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RepairabilityRatioInput { mode: string; label: string }
export interface RepairabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RepairabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RepairabilityRatioInput,
): RepairabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(repairabilityRatio({ name: "main", op: "configure", repairabilityfigures: [770, 1000, 430] })));
    lines.push(describe(repairabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(repairabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(repairabilityRatio({ name: "main", op: "configure", repairabilityfigures: [770, 1000, 430] })));
    lines.push(attempt("bad-op", () => repairabilityRatio({ name: "main", op: "peek" } as unknown as RepairabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => repairabilityRatio({ name: "main", op: "configure", repairabilityfigures: [770, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => repairabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-repairabilityfigures", () => repairabilityRatio({ name: "other", op: "configure", repairabilityfigures: [] } as unknown as RepairabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => repairabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RepairabilityRatioSpec)));
    lines.push(attempt("repairabilityfigures-on-query", () => repairabilityRatio({ name: "main", op: "query", repairabilityfigures: [770, 1000, 430], probe: 1 } as unknown as RepairabilityRatioSpec)));
    lines.push(attempt("secret-name", () => repairabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => repairabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RepairabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => repairabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RepairabilityRatioSpec)));
    lines.push(`clean ${describe(repairabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(repairabilityRatio({ name: "main", op: "configure", repairabilityfigures: [770, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RepairabilityRatioSpec, RepairabilityRatioResult>("repairabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RepairabilityRatioSpec, RepairabilityRatioResult>("repairabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-repairabilityfigures", () =>
      trap<RepairabilityRatioSpec, RepairabilityRatioResult>("repairabilityRatio", { name: "other", op: "configure", repairabilityfigures: [] })));
    lines.push(`clean ${describe(repairabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(repairabilityRatio({ name: "main", op: "configure", repairabilityfigures: [770, 1000, 430] })));
    const g = gate({ question: "finish repairability-ratio?" });
    const status = repairabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
