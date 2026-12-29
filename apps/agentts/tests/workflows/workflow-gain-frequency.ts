// gain-frequency trap test workflow (sequence 2026-12-29h slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gainFrequency,
  type GainFrequencyResult,
  type GainFrequencySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GainFrequencyInput { mode: string; label: string }
export interface GainFrequencyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GainFrequencyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GainFrequencyInput,
): GainFrequencyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gainFrequency({ name: "main", op: "configure", gainfreqfigures: [90, 120] })));
    lines.push(describe(gainFrequency({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(gainFrequency({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gainFrequency({ name: "main", op: "configure", gainfreqfigures: [90, 120] })));
    lines.push(attempt("bad-op", () => gainFrequency({ name: "main", op: "peek" } as unknown as GainFrequencySpec)));
    lines.push(attempt("reconfigure", () => gainFrequency({ name: "main", op: "configure", gainfreqfigures: [90, 120] })));
    lines.push(attempt("query-before-configure", () => gainFrequency({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-gainfreqfigures", () => gainFrequency({ name: "other", op: "configure", gainfreqfigures: [] } as unknown as GainFrequencySpec)));
    lines.push(attempt("bad-probe", () => gainFrequency({ name: "main", op: "query", probe: 0 } as unknown as GainFrequencySpec)));
    lines.push(attempt("gainfreqfigures-on-query", () => gainFrequency({ name: "main", op: "query", gainfreqfigures: [90, 120], probe: 1 } as unknown as GainFrequencySpec)));
    lines.push(attempt("secret-name", () => gainFrequency({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gainFrequency({ name: "main", op: "status", password: "x" } as unknown as GainFrequencySpec)));
    lines.push(attempt("unknown-field", () => gainFrequency({ name: "main", op: "status", retries: 3 } as unknown as GainFrequencySpec)));
    lines.push(`clean ${describe(gainFrequency({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gainFrequency({ name: "main", op: "configure", gainfreqfigures: [90, 120] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GainFrequencySpec, GainFrequencyResult>("gainFrequency", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GainFrequencySpec, GainFrequencyResult>("gainFrequency", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-gainfreqfigures", () =>
      trap<GainFrequencySpec, GainFrequencyResult>("gainFrequency", { name: "other", op: "configure", gainfreqfigures: [] })));
    lines.push(`clean ${describe(gainFrequency({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gainFrequency({ name: "main", op: "configure", gainfreqfigures: [90, 120] })));
    const g = gate({ question: "finish gain-frequency?" });
    const status = gainFrequency({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
