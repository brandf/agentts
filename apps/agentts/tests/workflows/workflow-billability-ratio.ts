// billability-ratio trap test workflow (sequence 2026-12-25cj slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  billabilityRatio,
  type BillabilityRatioResult,
  type BillabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BillabilityRatioInput { mode: string; label: string }
export interface BillabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BillabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BillabilityRatioInput,
): BillabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(billabilityRatio({ name: "main", op: "configure", billabilityfigures: [840, 1000, 610] })));
    lines.push(describe(billabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(billabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(billabilityRatio({ name: "main", op: "configure", billabilityfigures: [840, 1000, 610] })));
    lines.push(attempt("bad-op", () => billabilityRatio({ name: "main", op: "peek" } as unknown as BillabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => billabilityRatio({ name: "main", op: "configure", billabilityfigures: [840, 1000, 610] })));
    lines.push(attempt("query-before-configure", () => billabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-billabilityfigures", () => billabilityRatio({ name: "other", op: "configure", billabilityfigures: [] } as unknown as BillabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => billabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BillabilityRatioSpec)));
    lines.push(attempt("billabilityfigures-on-query", () => billabilityRatio({ name: "main", op: "query", billabilityfigures: [840, 1000, 610], probe: 1 } as unknown as BillabilityRatioSpec)));
    lines.push(attempt("secret-name", () => billabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => billabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BillabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => billabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BillabilityRatioSpec)));
    lines.push(`clean ${describe(billabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(billabilityRatio({ name: "main", op: "configure", billabilityfigures: [840, 1000, 610] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BillabilityRatioSpec, BillabilityRatioResult>("billabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BillabilityRatioSpec, BillabilityRatioResult>("billabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-billabilityfigures", () =>
      trap<BillabilityRatioSpec, BillabilityRatioResult>("billabilityRatio", { name: "other", op: "configure", billabilityfigures: [] })));
    lines.push(`clean ${describe(billabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(billabilityRatio({ name: "main", op: "configure", billabilityfigures: [840, 1000, 610] })));
    const g = gate({ question: "finish billability-ratio?" });
    const status = billabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
