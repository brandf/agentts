// groupability-ratio trap test workflow (sequence 2026-12-25bi slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  groupabilityRatio,
  type GroupabilityRatioResult,
  type GroupabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GroupabilityRatioInput { mode: string; label: string }
export interface GroupabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GroupabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GroupabilityRatioInput,
): GroupabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(groupabilityRatio({ name: "main", op: "configure", groupabilityfigures: [740, 1000, 520] })));
    lines.push(describe(groupabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(groupabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(groupabilityRatio({ name: "main", op: "configure", groupabilityfigures: [740, 1000, 520] })));
    lines.push(attempt("bad-op", () => groupabilityRatio({ name: "main", op: "peek" } as unknown as GroupabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => groupabilityRatio({ name: "main", op: "configure", groupabilityfigures: [740, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => groupabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupabilityfigures", () => groupabilityRatio({ name: "other", op: "configure", groupabilityfigures: [] } as unknown as GroupabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => groupabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as GroupabilityRatioSpec)));
    lines.push(attempt("groupabilityfigures-on-query", () => groupabilityRatio({ name: "main", op: "query", groupabilityfigures: [740, 1000, 520], probe: 1 } as unknown as GroupabilityRatioSpec)));
    lines.push(attempt("secret-name", () => groupabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => groupabilityRatio({ name: "main", op: "status", password: "x" } as unknown as GroupabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => groupabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as GroupabilityRatioSpec)));
    lines.push(`clean ${describe(groupabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(groupabilityRatio({ name: "main", op: "configure", groupabilityfigures: [740, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GroupabilityRatioSpec, GroupabilityRatioResult>("groupabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GroupabilityRatioSpec, GroupabilityRatioResult>("groupabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groupabilityfigures", () =>
      trap<GroupabilityRatioSpec, GroupabilityRatioResult>("groupabilityRatio", { name: "other", op: "configure", groupabilityfigures: [] })));
    lines.push(`clean ${describe(groupabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(groupabilityRatio({ name: "main", op: "configure", groupabilityfigures: [740, 1000, 520] })));
    const g = gate({ question: "finish groupability-ratio?" });
    const status = groupabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
