// time-under-water trap test workflow (sequence 2026-12-29f slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  timeUnderWater,
  type TimeUnderWaterResult,
  type TimeUnderWaterSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TimeUnderWaterInput { mode: string; label: string }
export interface TimeUnderWaterOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TimeUnderWaterResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TimeUnderWaterInput,
): TimeUnderWaterOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(timeUnderWater({ name: "main", op: "configure", underwaterfigures: [90, 180] })));
    lines.push(describe(timeUnderWater({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(timeUnderWater({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(timeUnderWater({ name: "main", op: "configure", underwaterfigures: [90, 180] })));
    lines.push(attempt("bad-op", () => timeUnderWater({ name: "main", op: "peek" } as unknown as TimeUnderWaterSpec)));
    lines.push(attempt("reconfigure", () => timeUnderWater({ name: "main", op: "configure", underwaterfigures: [90, 180] })));
    lines.push(attempt("query-before-configure", () => timeUnderWater({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-underwaterfigures", () => timeUnderWater({ name: "other", op: "configure", underwaterfigures: [] } as unknown as TimeUnderWaterSpec)));
    lines.push(attempt("bad-probe", () => timeUnderWater({ name: "main", op: "query", probe: 0 } as unknown as TimeUnderWaterSpec)));
    lines.push(attempt("underwaterfigures-on-query", () => timeUnderWater({ name: "main", op: "query", underwaterfigures: [90, 180], probe: 1 } as unknown as TimeUnderWaterSpec)));
    lines.push(attempt("secret-name", () => timeUnderWater({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => timeUnderWater({ name: "main", op: "status", password: "x" } as unknown as TimeUnderWaterSpec)));
    lines.push(attempt("unknown-field", () => timeUnderWater({ name: "main", op: "status", retries: 3 } as unknown as TimeUnderWaterSpec)));
    lines.push(`clean ${describe(timeUnderWater({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(timeUnderWater({ name: "main", op: "configure", underwaterfigures: [90, 180] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TimeUnderWaterSpec, TimeUnderWaterResult>("timeUnderWater", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TimeUnderWaterSpec, TimeUnderWaterResult>("timeUnderWater", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-underwaterfigures", () =>
      trap<TimeUnderWaterSpec, TimeUnderWaterResult>("timeUnderWater", { name: "other", op: "configure", underwaterfigures: [] })));
    lines.push(`clean ${describe(timeUnderWater({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(timeUnderWater({ name: "main", op: "configure", underwaterfigures: [90, 180] })));
    const g = gate({ question: "finish time-under-water?" });
    const status = timeUnderWater({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
