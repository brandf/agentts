// lapse-ratio trap test workflow (sequence 2026-12-25ar slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  lapseRatio,
  type LapseRatioResult,
  type LapseRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LapseRatioInput { mode: string; label: string }
export interface LapseRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LapseRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LapseRatioInput,
): LapseRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lapseRatio({ name: "main", op: "configure", lapsefigures: [70, 1000, 50] })));
    lines.push(describe(lapseRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(lapseRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lapseRatio({ name: "main", op: "configure", lapsefigures: [70, 1000, 50] })));
    lines.push(attempt("bad-op", () => lapseRatio({ name: "main", op: "peek" } as unknown as LapseRatioSpec)));
    lines.push(attempt("reconfigure", () => lapseRatio({ name: "main", op: "configure", lapsefigures: [70, 1000, 50] })));
    lines.push(attempt("query-before-configure", () => lapseRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-lapsefigures", () => lapseRatio({ name: "other", op: "configure", lapsefigures: [] } as unknown as LapseRatioSpec)));
    lines.push(attempt("bad-probe", () => lapseRatio({ name: "main", op: "query", probe: 0 } as unknown as LapseRatioSpec)));
    lines.push(attempt("lapsefigures-on-query", () => lapseRatio({ name: "main", op: "query", lapsefigures: [70, 1000, 50], probe: 1 } as unknown as LapseRatioSpec)));
    lines.push(attempt("secret-name", () => lapseRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => lapseRatio({ name: "main", op: "status", password: "x" } as unknown as LapseRatioSpec)));
    lines.push(attempt("unknown-field", () => lapseRatio({ name: "main", op: "status", retries: 3 } as unknown as LapseRatioSpec)));
    lines.push(`clean ${describe(lapseRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lapseRatio({ name: "main", op: "configure", lapsefigures: [70, 1000, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LapseRatioSpec, LapseRatioResult>("lapseRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LapseRatioSpec, LapseRatioResult>("lapseRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-lapsefigures", () =>
      trap<LapseRatioSpec, LapseRatioResult>("lapseRatio", { name: "other", op: "configure", lapsefigures: [] })));
    lines.push(`clean ${describe(lapseRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lapseRatio({ name: "main", op: "configure", lapsefigures: [70, 1000, 50] })));
    const g = gate({ question: "finish lapse-ratio?" });
    const status = lapseRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
