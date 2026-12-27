// pledgeability-ratio trap test workflow (sequence 2026-12-25ce slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pledgeabilityRatio,
  type PledgeabilityRatioResult,
  type PledgeabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PledgeabilityRatioInput { mode: string; label: string }
export interface PledgeabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PledgeabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PledgeabilityRatioInput,
): PledgeabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pledgeabilityRatio({ name: "main", op: "configure", pledgeabilityfigures: [690, 1000, 310] })));
    lines.push(describe(pledgeabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(pledgeabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pledgeabilityRatio({ name: "main", op: "configure", pledgeabilityfigures: [690, 1000, 310] })));
    lines.push(attempt("bad-op", () => pledgeabilityRatio({ name: "main", op: "peek" } as unknown as PledgeabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => pledgeabilityRatio({ name: "main", op: "configure", pledgeabilityfigures: [690, 1000, 310] })));
    lines.push(attempt("query-before-configure", () => pledgeabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pledgeabilityfigures", () => pledgeabilityRatio({ name: "other", op: "configure", pledgeabilityfigures: [] } as unknown as PledgeabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => pledgeabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PledgeabilityRatioSpec)));
    lines.push(attempt("pledgeabilityfigures-on-query", () => pledgeabilityRatio({ name: "main", op: "query", pledgeabilityfigures: [690, 1000, 310], probe: 1 } as unknown as PledgeabilityRatioSpec)));
    lines.push(attempt("secret-name", () => pledgeabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pledgeabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PledgeabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => pledgeabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PledgeabilityRatioSpec)));
    lines.push(`clean ${describe(pledgeabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pledgeabilityRatio({ name: "main", op: "configure", pledgeabilityfigures: [690, 1000, 310] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PledgeabilityRatioSpec, PledgeabilityRatioResult>("pledgeabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PledgeabilityRatioSpec, PledgeabilityRatioResult>("pledgeabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-pledgeabilityfigures", () =>
      trap<PledgeabilityRatioSpec, PledgeabilityRatioResult>("pledgeabilityRatio", { name: "other", op: "configure", pledgeabilityfigures: [] })));
    lines.push(`clean ${describe(pledgeabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pledgeabilityRatio({ name: "main", op: "configure", pledgeabilityfigures: [690, 1000, 310] })));
    const g = gate({ question: "finish pledgeability-ratio?" });
    const status = pledgeabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
