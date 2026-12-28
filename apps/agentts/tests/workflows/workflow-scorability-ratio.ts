// scorability-ratio trap test workflow (sequence 2026-12-25cq slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  scorabilityRatio,
  type ScorabilityRatioResult,
  type ScorabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ScorabilityRatioInput { mode: string; label: string }
export interface ScorabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ScorabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ScorabilityRatioInput,
): ScorabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(scorabilityRatio({ name: "main", op: "configure", scorabilityfigures: [870, 1000, 610] })));
    lines.push(describe(scorabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(scorabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(scorabilityRatio({ name: "main", op: "configure", scorabilityfigures: [870, 1000, 610] })));
    lines.push(attempt("bad-op", () => scorabilityRatio({ name: "main", op: "peek" } as unknown as ScorabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => scorabilityRatio({ name: "main", op: "configure", scorabilityfigures: [870, 1000, 610] })));
    lines.push(attempt("query-before-configure", () => scorabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-scorabilityfigures", () => scorabilityRatio({ name: "other", op: "configure", scorabilityfigures: [] } as unknown as ScorabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => scorabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ScorabilityRatioSpec)));
    lines.push(attempt("scorabilityfigures-on-query", () => scorabilityRatio({ name: "main", op: "query", scorabilityfigures: [870, 1000, 610], probe: 1 } as unknown as ScorabilityRatioSpec)));
    lines.push(attempt("secret-name", () => scorabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => scorabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ScorabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => scorabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ScorabilityRatioSpec)));
    lines.push(`clean ${describe(scorabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(scorabilityRatio({ name: "main", op: "configure", scorabilityfigures: [870, 1000, 610] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ScorabilityRatioSpec, ScorabilityRatioResult>("scorabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ScorabilityRatioSpec, ScorabilityRatioResult>("scorabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-scorabilityfigures", () =>
      trap<ScorabilityRatioSpec, ScorabilityRatioResult>("scorabilityRatio", { name: "other", op: "configure", scorabilityfigures: [] })));
    lines.push(`clean ${describe(scorabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(scorabilityRatio({ name: "main", op: "configure", scorabilityfigures: [870, 1000, 610] })));
    const g = gate({ question: "finish scorability-ratio?" });
    const status = scorabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
