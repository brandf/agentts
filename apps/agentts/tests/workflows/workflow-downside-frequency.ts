// downside-frequency trap test workflow (sequence 2026-12-29h slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  downsideFrequency,
  type DownsideFrequencyResult,
  type DownsideFrequencySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DownsideFrequencyInput { mode: string; label: string }
export interface DownsideFrequencyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DownsideFrequencyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DownsideFrequencyInput,
): DownsideFrequencyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(downsideFrequency({ name: "main", op: "configure", downfreqfigures: [24, 96] })));
    lines.push(describe(downsideFrequency({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(downsideFrequency({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(downsideFrequency({ name: "main", op: "configure", downfreqfigures: [24, 96] })));
    lines.push(attempt("bad-op", () => downsideFrequency({ name: "main", op: "peek" } as unknown as DownsideFrequencySpec)));
    lines.push(attempt("reconfigure", () => downsideFrequency({ name: "main", op: "configure", downfreqfigures: [24, 96] })));
    lines.push(attempt("query-before-configure", () => downsideFrequency({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-downfreqfigures", () => downsideFrequency({ name: "other", op: "configure", downfreqfigures: [] } as unknown as DownsideFrequencySpec)));
    lines.push(attempt("bad-probe", () => downsideFrequency({ name: "main", op: "query", probe: 0 } as unknown as DownsideFrequencySpec)));
    lines.push(attempt("downfreqfigures-on-query", () => downsideFrequency({ name: "main", op: "query", downfreqfigures: [24, 96], probe: 1 } as unknown as DownsideFrequencySpec)));
    lines.push(attempt("secret-name", () => downsideFrequency({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => downsideFrequency({ name: "main", op: "status", password: "x" } as unknown as DownsideFrequencySpec)));
    lines.push(attempt("unknown-field", () => downsideFrequency({ name: "main", op: "status", retries: 3 } as unknown as DownsideFrequencySpec)));
    lines.push(`clean ${describe(downsideFrequency({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(downsideFrequency({ name: "main", op: "configure", downfreqfigures: [24, 96] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DownsideFrequencySpec, DownsideFrequencyResult>("downsideFrequency", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DownsideFrequencySpec, DownsideFrequencyResult>("downsideFrequency", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-downfreqfigures", () =>
      trap<DownsideFrequencySpec, DownsideFrequencyResult>("downsideFrequency", { name: "other", op: "configure", downfreqfigures: [] })));
    lines.push(`clean ${describe(downsideFrequency({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(downsideFrequency({ name: "main", op: "configure", downfreqfigures: [24, 96] })));
    const g = gate({ question: "finish downside-frequency?" });
    const status = downsideFrequency({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
