// branchability-ratio trap test workflow (sequence 2026-12-25bs slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  branchabilityRatio,
  type BranchabilityRatioResult,
  type BranchabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BranchabilityRatioInput { mode: string; label: string }
export interface BranchabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BranchabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BranchabilityRatioInput,
): BranchabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(branchabilityRatio({ name: "main", op: "configure", branchabilityfigures: [730, 1000, 420] })));
    lines.push(describe(branchabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(branchabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(branchabilityRatio({ name: "main", op: "configure", branchabilityfigures: [730, 1000, 420] })));
    lines.push(attempt("bad-op", () => branchabilityRatio({ name: "main", op: "peek" } as unknown as BranchabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => branchabilityRatio({ name: "main", op: "configure", branchabilityfigures: [730, 1000, 420] })));
    lines.push(attempt("query-before-configure", () => branchabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-branchabilityfigures", () => branchabilityRatio({ name: "other", op: "configure", branchabilityfigures: [] } as unknown as BranchabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => branchabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BranchabilityRatioSpec)));
    lines.push(attempt("branchabilityfigures-on-query", () => branchabilityRatio({ name: "main", op: "query", branchabilityfigures: [730, 1000, 420], probe: 1 } as unknown as BranchabilityRatioSpec)));
    lines.push(attempt("secret-name", () => branchabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => branchabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BranchabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => branchabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BranchabilityRatioSpec)));
    lines.push(`clean ${describe(branchabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(branchabilityRatio({ name: "main", op: "configure", branchabilityfigures: [730, 1000, 420] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BranchabilityRatioSpec, BranchabilityRatioResult>("branchabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BranchabilityRatioSpec, BranchabilityRatioResult>("branchabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-branchabilityfigures", () =>
      trap<BranchabilityRatioSpec, BranchabilityRatioResult>("branchabilityRatio", { name: "other", op: "configure", branchabilityfigures: [] })));
    lines.push(`clean ${describe(branchabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(branchabilityRatio({ name: "main", op: "configure", branchabilityfigures: [730, 1000, 420] })));
    const g = gate({ question: "finish branchability-ratio?" });
    const status = branchabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
