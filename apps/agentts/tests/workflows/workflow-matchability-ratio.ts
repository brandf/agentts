// matchability-ratio trap test workflow (sequence 2026-12-25cn slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  matchabilityRatio,
  type MatchabilityRatioResult,
  type MatchabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MatchabilityRatioInput { mode: string; label: string }
export interface MatchabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MatchabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MatchabilityRatioInput,
): MatchabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(matchabilityRatio({ name: "main", op: "configure", matchabilityfigures: [770, 1000, 510] })));
    lines.push(describe(matchabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(matchabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(matchabilityRatio({ name: "main", op: "configure", matchabilityfigures: [770, 1000, 510] })));
    lines.push(attempt("bad-op", () => matchabilityRatio({ name: "main", op: "peek" } as unknown as MatchabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => matchabilityRatio({ name: "main", op: "configure", matchabilityfigures: [770, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => matchabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-matchabilityfigures", () => matchabilityRatio({ name: "other", op: "configure", matchabilityfigures: [] } as unknown as MatchabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => matchabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MatchabilityRatioSpec)));
    lines.push(attempt("matchabilityfigures-on-query", () => matchabilityRatio({ name: "main", op: "query", matchabilityfigures: [770, 1000, 510], probe: 1 } as unknown as MatchabilityRatioSpec)));
    lines.push(attempt("secret-name", () => matchabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => matchabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MatchabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => matchabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MatchabilityRatioSpec)));
    lines.push(`clean ${describe(matchabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(matchabilityRatio({ name: "main", op: "configure", matchabilityfigures: [770, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MatchabilityRatioSpec, MatchabilityRatioResult>("matchabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MatchabilityRatioSpec, MatchabilityRatioResult>("matchabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-matchabilityfigures", () =>
      trap<MatchabilityRatioSpec, MatchabilityRatioResult>("matchabilityRatio", { name: "other", op: "configure", matchabilityfigures: [] })));
    lines.push(`clean ${describe(matchabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(matchabilityRatio({ name: "main", op: "configure", matchabilityfigures: [770, 1000, 510] })));
    const g = gate({ question: "finish matchability-ratio?" });
    const status = matchabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
