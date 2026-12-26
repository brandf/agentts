// rankability-ratio trap test workflow (sequence 2026-12-25bi slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rankabilityRatio,
  type RankabilityRatioResult,
  type RankabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RankabilityRatioInput { mode: string; label: string }
export interface RankabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RankabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RankabilityRatioInput,
): RankabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rankabilityRatio({ name: "main", op: "configure", rankabilityfigures: [810, 1000, 590] })));
    lines.push(describe(rankabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(rankabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rankabilityRatio({ name: "main", op: "configure", rankabilityfigures: [810, 1000, 590] })));
    lines.push(attempt("bad-op", () => rankabilityRatio({ name: "main", op: "peek" } as unknown as RankabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => rankabilityRatio({ name: "main", op: "configure", rankabilityfigures: [810, 1000, 590] })));
    lines.push(attempt("query-before-configure", () => rankabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rankabilityfigures", () => rankabilityRatio({ name: "other", op: "configure", rankabilityfigures: [] } as unknown as RankabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => rankabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RankabilityRatioSpec)));
    lines.push(attempt("rankabilityfigures-on-query", () => rankabilityRatio({ name: "main", op: "query", rankabilityfigures: [810, 1000, 590], probe: 1 } as unknown as RankabilityRatioSpec)));
    lines.push(attempt("secret-name", () => rankabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rankabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RankabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => rankabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RankabilityRatioSpec)));
    lines.push(`clean ${describe(rankabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rankabilityRatio({ name: "main", op: "configure", rankabilityfigures: [810, 1000, 590] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RankabilityRatioSpec, RankabilityRatioResult>("rankabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RankabilityRatioSpec, RankabilityRatioResult>("rankabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rankabilityfigures", () =>
      trap<RankabilityRatioSpec, RankabilityRatioResult>("rankabilityRatio", { name: "other", op: "configure", rankabilityfigures: [] })));
    lines.push(`clean ${describe(rankabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rankabilityRatio({ name: "main", op: "configure", rankabilityfigures: [810, 1000, 590] })));
    const g = gate({ question: "finish rankability-ratio?" });
    const status = rankabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
