// days-inventory-outstanding trap test workflow (sequence 2026-12-25ak slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  daysInventoryOutstanding,
  type DaysInventoryOutstandingResult,
  type DaysInventoryOutstandingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DaysInventoryOutstandingInput { mode: string; label: string }
export interface DaysInventoryOutstandingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DaysInventoryOutstandingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DaysInventoryOutstandingInput,
): DaysInventoryOutstandingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(daysInventoryOutstanding({ name: "main", op: "configure", diofigures: [120, 960, 60] })));
    lines.push(describe(daysInventoryOutstanding({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(daysInventoryOutstanding({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(daysInventoryOutstanding({ name: "main", op: "configure", diofigures: [120, 960, 60] })));
    lines.push(attempt("bad-op", () => daysInventoryOutstanding({ name: "main", op: "peek" } as unknown as DaysInventoryOutstandingSpec)));
    lines.push(attempt("reconfigure", () => daysInventoryOutstanding({ name: "main", op: "configure", diofigures: [120, 960, 60] })));
    lines.push(attempt("query-before-configure", () => daysInventoryOutstanding({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-diofigures", () => daysInventoryOutstanding({ name: "other", op: "configure", diofigures: [] } as unknown as DaysInventoryOutstandingSpec)));
    lines.push(attempt("bad-probe", () => daysInventoryOutstanding({ name: "main", op: "query", probe: 0 } as unknown as DaysInventoryOutstandingSpec)));
    lines.push(attempt("diofigures-on-query", () => daysInventoryOutstanding({ name: "main", op: "query", diofigures: [120, 960, 60], probe: 1 } as unknown as DaysInventoryOutstandingSpec)));
    lines.push(attempt("secret-name", () => daysInventoryOutstanding({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => daysInventoryOutstanding({ name: "main", op: "status", password: "x" } as unknown as DaysInventoryOutstandingSpec)));
    lines.push(attempt("unknown-field", () => daysInventoryOutstanding({ name: "main", op: "status", retries: 3 } as unknown as DaysInventoryOutstandingSpec)));
    lines.push(`clean ${describe(daysInventoryOutstanding({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(daysInventoryOutstanding({ name: "main", op: "configure", diofigures: [120, 960, 60] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DaysInventoryOutstandingSpec, DaysInventoryOutstandingResult>("daysInventoryOutstanding", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DaysInventoryOutstandingSpec, DaysInventoryOutstandingResult>("daysInventoryOutstanding", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-diofigures", () =>
      trap<DaysInventoryOutstandingSpec, DaysInventoryOutstandingResult>("daysInventoryOutstanding", { name: "other", op: "configure", diofigures: [] })));
    lines.push(`clean ${describe(daysInventoryOutstanding({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(daysInventoryOutstanding({ name: "main", op: "configure", diofigures: [120, 960, 60] })));
    const g = gate({ question: "finish days-inventory-outstanding?" });
    const status = daysInventoryOutstanding({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
