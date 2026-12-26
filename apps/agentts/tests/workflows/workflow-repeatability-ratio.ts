// repeatability-ratio trap test workflow (sequence 2026-12-25bd slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  repeatabilityRatio,
  type RepeatabilityRatioResult,
  type RepeatabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RepeatabilityRatioInput { mode: string; label: string }
export interface RepeatabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RepeatabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RepeatabilityRatioInput,
): RepeatabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(repeatabilityRatio({ name: "main", op: "configure", repeatabilityfigures: [920, 1000, 860] })));
    lines.push(describe(repeatabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(repeatabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(repeatabilityRatio({ name: "main", op: "configure", repeatabilityfigures: [920, 1000, 860] })));
    lines.push(attempt("bad-op", () => repeatabilityRatio({ name: "main", op: "peek" } as unknown as RepeatabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => repeatabilityRatio({ name: "main", op: "configure", repeatabilityfigures: [920, 1000, 860] })));
    lines.push(attempt("query-before-configure", () => repeatabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-repeatabilityfigures", () => repeatabilityRatio({ name: "other", op: "configure", repeatabilityfigures: [] } as unknown as RepeatabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => repeatabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RepeatabilityRatioSpec)));
    lines.push(attempt("repeatabilityfigures-on-query", () => repeatabilityRatio({ name: "main", op: "query", repeatabilityfigures: [920, 1000, 860], probe: 1 } as unknown as RepeatabilityRatioSpec)));
    lines.push(attempt("secret-name", () => repeatabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => repeatabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RepeatabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => repeatabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RepeatabilityRatioSpec)));
    lines.push(`clean ${describe(repeatabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(repeatabilityRatio({ name: "main", op: "configure", repeatabilityfigures: [920, 1000, 860] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RepeatabilityRatioSpec, RepeatabilityRatioResult>("repeatabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RepeatabilityRatioSpec, RepeatabilityRatioResult>("repeatabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-repeatabilityfigures", () =>
      trap<RepeatabilityRatioSpec, RepeatabilityRatioResult>("repeatabilityRatio", { name: "other", op: "configure", repeatabilityfigures: [] })));
    lines.push(`clean ${describe(repeatabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(repeatabilityRatio({ name: "main", op: "configure", repeatabilityfigures: [920, 1000, 860] })));
    const g = gate({ question: "finish repeatability-ratio?" });
    const status = repeatabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
