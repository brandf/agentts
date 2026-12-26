// staffing-ratio trap test workflow (sequence 2026-12-25aw slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  staffingRatio,
  type StaffingRatioResult,
  type StaffingRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StaffingRatioInput { mode: string; label: string }
export interface StaffingRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: StaffingRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: StaffingRatioInput,
): StaffingRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(staffingRatio({ name: "main", op: "configure", staffingfigures: [570, 1000, 430] })));
    lines.push(describe(staffingRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(staffingRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(staffingRatio({ name: "main", op: "configure", staffingfigures: [570, 1000, 430] })));
    lines.push(attempt("bad-op", () => staffingRatio({ name: "main", op: "peek" } as unknown as StaffingRatioSpec)));
    lines.push(attempt("reconfigure", () => staffingRatio({ name: "main", op: "configure", staffingfigures: [570, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => staffingRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-staffingfigures", () => staffingRatio({ name: "other", op: "configure", staffingfigures: [] } as unknown as StaffingRatioSpec)));
    lines.push(attempt("bad-probe", () => staffingRatio({ name: "main", op: "query", probe: 0 } as unknown as StaffingRatioSpec)));
    lines.push(attempt("staffingfigures-on-query", () => staffingRatio({ name: "main", op: "query", staffingfigures: [570, 1000, 430], probe: 1 } as unknown as StaffingRatioSpec)));
    lines.push(attempt("secret-name", () => staffingRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => staffingRatio({ name: "main", op: "status", password: "x" } as unknown as StaffingRatioSpec)));
    lines.push(attempt("unknown-field", () => staffingRatio({ name: "main", op: "status", retries: 3 } as unknown as StaffingRatioSpec)));
    lines.push(`clean ${describe(staffingRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(staffingRatio({ name: "main", op: "configure", staffingfigures: [570, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<StaffingRatioSpec, StaffingRatioResult>("staffingRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StaffingRatioSpec, StaffingRatioResult>("staffingRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-staffingfigures", () =>
      trap<StaffingRatioSpec, StaffingRatioResult>("staffingRatio", { name: "other", op: "configure", staffingfigures: [] })));
    lines.push(`clean ${describe(staffingRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(staffingRatio({ name: "main", op: "configure", staffingfigures: [570, 1000, 430] })));
    const g = gate({ question: "finish staffing-ratio?" });
    const status = staffingRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
