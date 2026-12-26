// claim-frequency-ratio trap test workflow (sequence 2026-12-25aq slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  claimFrequencyRatio,
  type ClaimFrequencyRatioResult,
  type ClaimFrequencyRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ClaimFrequencyRatioInput { mode: string; label: string }
export interface ClaimFrequencyRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ClaimFrequencyRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ClaimFrequencyRatioInput,
): ClaimFrequencyRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(claimFrequencyRatio({ name: "main", op: "configure", claimfrequencyfigures: [120, 1000, 40] })));
    lines.push(describe(claimFrequencyRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(claimFrequencyRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(claimFrequencyRatio({ name: "main", op: "configure", claimfrequencyfigures: [120, 1000, 40] })));
    lines.push(attempt("bad-op", () => claimFrequencyRatio({ name: "main", op: "peek" } as unknown as ClaimFrequencyRatioSpec)));
    lines.push(attempt("reconfigure", () => claimFrequencyRatio({ name: "main", op: "configure", claimfrequencyfigures: [120, 1000, 40] })));
    lines.push(attempt("query-before-configure", () => claimFrequencyRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-claimfrequencyfigures", () => claimFrequencyRatio({ name: "other", op: "configure", claimfrequencyfigures: [] } as unknown as ClaimFrequencyRatioSpec)));
    lines.push(attempt("bad-probe", () => claimFrequencyRatio({ name: "main", op: "query", probe: 0 } as unknown as ClaimFrequencyRatioSpec)));
    lines.push(attempt("claimfrequencyfigures-on-query", () => claimFrequencyRatio({ name: "main", op: "query", claimfrequencyfigures: [120, 1000, 40], probe: 1 } as unknown as ClaimFrequencyRatioSpec)));
    lines.push(attempt("secret-name", () => claimFrequencyRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => claimFrequencyRatio({ name: "main", op: "status", password: "x" } as unknown as ClaimFrequencyRatioSpec)));
    lines.push(attempt("unknown-field", () => claimFrequencyRatio({ name: "main", op: "status", retries: 3 } as unknown as ClaimFrequencyRatioSpec)));
    lines.push(`clean ${describe(claimFrequencyRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(claimFrequencyRatio({ name: "main", op: "configure", claimfrequencyfigures: [120, 1000, 40] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ClaimFrequencyRatioSpec, ClaimFrequencyRatioResult>("claimFrequencyRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ClaimFrequencyRatioSpec, ClaimFrequencyRatioResult>("claimFrequencyRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-claimfrequencyfigures", () =>
      trap<ClaimFrequencyRatioSpec, ClaimFrequencyRatioResult>("claimFrequencyRatio", { name: "other", op: "configure", claimfrequencyfigures: [] })));
    lines.push(`clean ${describe(claimFrequencyRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(claimFrequencyRatio({ name: "main", op: "configure", claimfrequencyfigures: [120, 1000, 40] })));
    const g = gate({ question: "finish claim-frequency-ratio?" });
    const status = claimFrequencyRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
