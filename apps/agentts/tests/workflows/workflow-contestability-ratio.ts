// contestability-ratio trap test workflow (sequence 2026-12-25bz slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  contestabilityRatio,
  type ContestabilityRatioResult,
  type ContestabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ContestabilityRatioInput { mode: string; label: string }
export interface ContestabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ContestabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ContestabilityRatioInput,
): ContestabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(contestabilityRatio({ name: "main", op: "configure", contestabilityfigures: [690, 1000, 410] })));
    lines.push(describe(contestabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(contestabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(contestabilityRatio({ name: "main", op: "configure", contestabilityfigures: [690, 1000, 410] })));
    lines.push(attempt("bad-op", () => contestabilityRatio({ name: "main", op: "peek" } as unknown as ContestabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => contestabilityRatio({ name: "main", op: "configure", contestabilityfigures: [690, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => contestabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-contestabilityfigures", () => contestabilityRatio({ name: "other", op: "configure", contestabilityfigures: [] } as unknown as ContestabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => contestabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ContestabilityRatioSpec)));
    lines.push(attempt("contestabilityfigures-on-query", () => contestabilityRatio({ name: "main", op: "query", contestabilityfigures: [690, 1000, 410], probe: 1 } as unknown as ContestabilityRatioSpec)));
    lines.push(attempt("secret-name", () => contestabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => contestabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ContestabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => contestabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ContestabilityRatioSpec)));
    lines.push(`clean ${describe(contestabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(contestabilityRatio({ name: "main", op: "configure", contestabilityfigures: [690, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ContestabilityRatioSpec, ContestabilityRatioResult>("contestabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ContestabilityRatioSpec, ContestabilityRatioResult>("contestabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-contestabilityfigures", () =>
      trap<ContestabilityRatioSpec, ContestabilityRatioResult>("contestabilityRatio", { name: "other", op: "configure", contestabilityfigures: [] })));
    lines.push(`clean ${describe(contestabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(contestabilityRatio({ name: "main", op: "configure", contestabilityfigures: [690, 1000, 410] })));
    const g = gate({ question: "finish contestability-ratio?" });
    const status = contestabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
