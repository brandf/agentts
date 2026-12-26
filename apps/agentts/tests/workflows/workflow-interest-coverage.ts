// interest-coverage trap test workflow (sequence 2026-12-25ae slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  interestCoverage,
  type InterestCoverageResult,
  type InterestCoverageSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InterestCoverageInput { mode: string; label: string }
export interface InterestCoverageOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InterestCoverageResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InterestCoverageInput,
): InterestCoverageOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(interestCoverage({ name: "main", op: "configure", debtserviceinputs: [90, 30, 15] })));
    lines.push(describe(interestCoverage({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(interestCoverage({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(interestCoverage({ name: "main", op: "configure", debtserviceinputs: [90, 30, 15] })));
    lines.push(attempt("bad-op", () => interestCoverage({ name: "main", op: "peek" } as unknown as InterestCoverageSpec)));
    lines.push(attempt("reconfigure", () => interestCoverage({ name: "main", op: "configure", debtserviceinputs: [90, 30, 15] })));
    lines.push(attempt("query-before-configure", () => interestCoverage({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-debtserviceinputs", () => interestCoverage({ name: "other", op: "configure", debtserviceinputs: [] } as unknown as InterestCoverageSpec)));
    lines.push(attempt("bad-probe", () => interestCoverage({ name: "main", op: "query", probe: 0 } as unknown as InterestCoverageSpec)));
    lines.push(attempt("debtserviceinputs-on-query", () => interestCoverage({ name: "main", op: "query", debtserviceinputs: [90, 30, 15], probe: 1 } as unknown as InterestCoverageSpec)));
    lines.push(attempt("secret-name", () => interestCoverage({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => interestCoverage({ name: "main", op: "status", password: "x" } as unknown as InterestCoverageSpec)));
    lines.push(attempt("unknown-field", () => interestCoverage({ name: "main", op: "status", retries: 3 } as unknown as InterestCoverageSpec)));
    lines.push(`clean ${describe(interestCoverage({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(interestCoverage({ name: "main", op: "configure", debtserviceinputs: [90, 30, 15] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InterestCoverageSpec, InterestCoverageResult>("interestCoverage", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InterestCoverageSpec, InterestCoverageResult>("interestCoverage", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-debtserviceinputs", () =>
      trap<InterestCoverageSpec, InterestCoverageResult>("interestCoverage", { name: "other", op: "configure", debtserviceinputs: [] })));
    lines.push(`clean ${describe(interestCoverage({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(interestCoverage({ name: "main", op: "configure", debtserviceinputs: [90, 30, 15] })));
    const g = gate({ question: "finish interest-coverage?" });
    const status = interestCoverage({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
