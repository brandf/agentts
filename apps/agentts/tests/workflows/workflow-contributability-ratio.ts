// contributability-ratio trap test workflow (sequence 2026-12-25cm slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  contributabilityRatio,
  type ContributabilityRatioResult,
  type ContributabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ContributabilityRatioInput { mode: string; label: string }
export interface ContributabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ContributabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ContributabilityRatioInput,
): ContributabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(contributabilityRatio({ name: "main", op: "configure", contributabilityfigures: [680, 1000, 390] })));
    lines.push(describe(contributabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(contributabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(contributabilityRatio({ name: "main", op: "configure", contributabilityfigures: [680, 1000, 390] })));
    lines.push(attempt("bad-op", () => contributabilityRatio({ name: "main", op: "peek" } as unknown as ContributabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => contributabilityRatio({ name: "main", op: "configure", contributabilityfigures: [680, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => contributabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-contributabilityfigures", () => contributabilityRatio({ name: "other", op: "configure", contributabilityfigures: [] } as unknown as ContributabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => contributabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ContributabilityRatioSpec)));
    lines.push(attempt("contributabilityfigures-on-query", () => contributabilityRatio({ name: "main", op: "query", contributabilityfigures: [680, 1000, 390], probe: 1 } as unknown as ContributabilityRatioSpec)));
    lines.push(attempt("secret-name", () => contributabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => contributabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ContributabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => contributabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ContributabilityRatioSpec)));
    lines.push(`clean ${describe(contributabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(contributabilityRatio({ name: "main", op: "configure", contributabilityfigures: [680, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ContributabilityRatioSpec, ContributabilityRatioResult>("contributabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ContributabilityRatioSpec, ContributabilityRatioResult>("contributabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-contributabilityfigures", () =>
      trap<ContributabilityRatioSpec, ContributabilityRatioResult>("contributabilityRatio", { name: "other", op: "configure", contributabilityfigures: [] })));
    lines.push(`clean ${describe(contributabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(contributabilityRatio({ name: "main", op: "configure", contributabilityfigures: [680, 1000, 390] })));
    const g = gate({ question: "finish contributability-ratio?" });
    const status = contributabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
