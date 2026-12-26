// days-sales-outstanding trap test workflow (sequence 2026-12-25ak slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  daysSalesOutstanding,
  type DaysSalesOutstandingResult,
  type DaysSalesOutstandingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DaysSalesOutstandingInput { mode: string; label: string }
export interface DaysSalesOutstandingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DaysSalesOutstandingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DaysSalesOutstandingInput,
): DaysSalesOutstandingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(daysSalesOutstanding({ name: "main", op: "configure", dsofigures: [100, 1000, 50] })));
    lines.push(describe(daysSalesOutstanding({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(daysSalesOutstanding({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(daysSalesOutstanding({ name: "main", op: "configure", dsofigures: [100, 1000, 50] })));
    lines.push(attempt("bad-op", () => daysSalesOutstanding({ name: "main", op: "peek" } as unknown as DaysSalesOutstandingSpec)));
    lines.push(attempt("reconfigure", () => daysSalesOutstanding({ name: "main", op: "configure", dsofigures: [100, 1000, 50] })));
    lines.push(attempt("query-before-configure", () => daysSalesOutstanding({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-dsofigures", () => daysSalesOutstanding({ name: "other", op: "configure", dsofigures: [] } as unknown as DaysSalesOutstandingSpec)));
    lines.push(attempt("bad-probe", () => daysSalesOutstanding({ name: "main", op: "query", probe: 0 } as unknown as DaysSalesOutstandingSpec)));
    lines.push(attempt("dsofigures-on-query", () => daysSalesOutstanding({ name: "main", op: "query", dsofigures: [100, 1000, 50], probe: 1 } as unknown as DaysSalesOutstandingSpec)));
    lines.push(attempt("secret-name", () => daysSalesOutstanding({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => daysSalesOutstanding({ name: "main", op: "status", password: "x" } as unknown as DaysSalesOutstandingSpec)));
    lines.push(attempt("unknown-field", () => daysSalesOutstanding({ name: "main", op: "status", retries: 3 } as unknown as DaysSalesOutstandingSpec)));
    lines.push(`clean ${describe(daysSalesOutstanding({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(daysSalesOutstanding({ name: "main", op: "configure", dsofigures: [100, 1000, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DaysSalesOutstandingSpec, DaysSalesOutstandingResult>("daysSalesOutstanding", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DaysSalesOutstandingSpec, DaysSalesOutstandingResult>("daysSalesOutstanding", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dsofigures", () =>
      trap<DaysSalesOutstandingSpec, DaysSalesOutstandingResult>("daysSalesOutstanding", { name: "other", op: "configure", dsofigures: [] })));
    lines.push(`clean ${describe(daysSalesOutstanding({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(daysSalesOutstanding({ name: "main", op: "configure", dsofigures: [100, 1000, 50] })));
    const g = gate({ question: "finish days-sales-outstanding?" });
    const status = daysSalesOutstanding({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
