// multiplicative-weights trap test workflow (PM
// 2026-12-24g slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  multiplicativeWeights,
  type MultiplicativeWeightsResult,
  type MultiplicativeWeightsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MultiplicativeWeightsInput { mode: string; label: string }
export interface MultiplicativeWeightsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MultiplicativeWeightsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MultiplicativeWeightsInput,
): MultiplicativeWeightsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(multiplicativeWeights({ name: "main", op: "configure", experts: ["alpha", "beta", "gamma", "delta"], losses: ["0.1,0.4,0.9,0.2", "0.2,0.3,0.8,0.4", "0.0,0.5,1.0,0.3"], rate: 0.5 })));
    lines.push(describe(multiplicativeWeights({ name: "main", op: "query", probe: "alpha" })));
    lines.push(describe(multiplicativeWeights({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(multiplicativeWeights({ name: "main", op: "configure", experts: ["alpha", "beta", "gamma", "delta"], losses: ["0.1,0.4,0.9,0.2", "0.2,0.3,0.8,0.4", "0.0,0.5,1.0,0.3"], rate: 0.5 })));
    lines.push(attempt("bad-op", () => multiplicativeWeights({ name: "main", op: "peek" } as unknown as MultiplicativeWeightsSpec)));
    lines.push(attempt("reconfigure", () => multiplicativeWeights({ name: "main", op: "configure", experts: ["alpha", "beta", "gamma", "delta"], losses: ["0.1,0.4,0.9,0.2", "0.2,0.3,0.8,0.4", "0.0,0.5,1.0,0.3"], rate: 0.5 })));
    lines.push(attempt("query-before-configure", () => multiplicativeWeights({ name: "fresh", op: "query", probe: "alpha" })));
    lines.push(attempt("bad-experts", () => multiplicativeWeights({ name: "other", op: "configure", experts: ["alpha", "alpha"], losses: ["0.1,0.4"], rate: 0.5 })));
    lines.push(attempt("bad-losses", () => multiplicativeWeights({ name: "other", op: "configure", experts: ["alpha", "beta"], losses: ["0.1"], rate: 0.5 })));
    lines.push(attempt("bad-rate", () => multiplicativeWeights({ name: "other", op: "configure", experts: ["alpha", "beta"], losses: ["0.1,0.4"], rate: 0 })));
    lines.push(attempt("bad-probe", () => multiplicativeWeights({ name: "main", op: "query", probe: "omega" })));
    lines.push(attempt("experts-on-query", () => multiplicativeWeights({ name: "main", op: "query", experts: ["alpha", "beta"], probe: "alpha" })));
    lines.push(attempt("secret-name", () => multiplicativeWeights({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => multiplicativeWeights({ name: "main", op: "status", password: "x" } as unknown as MultiplicativeWeightsSpec)));
    lines.push(attempt("unknown-field", () => multiplicativeWeights({ name: "main", op: "status", retries: 3 } as unknown as MultiplicativeWeightsSpec)));
    lines.push(`clean ${describe(multiplicativeWeights({ name: "main", op: "query", probe: "alpha" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(multiplicativeWeights({ name: "main", op: "configure", experts: ["alpha", "beta", "gamma", "delta"], losses: ["0.1,0.4,0.9,0.2", "0.2,0.3,0.8,0.4", "0.0,0.5,1.0,0.3"], rate: 0.5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MultiplicativeWeightsSpec, MultiplicativeWeightsResult>("multiplicativeWeights", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MultiplicativeWeightsSpec, MultiplicativeWeightsResult>("multiplicativeWeights", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rate", () =>
      trap<MultiplicativeWeightsSpec, MultiplicativeWeightsResult>("multiplicativeWeights", { name: "other", op: "configure", experts: ["alpha", "beta"], losses: ["0.1,0.4"], rate: 0 })));
    lines.push(`clean ${describe(multiplicativeWeights({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(multiplicativeWeights({ name: "main", op: "configure", experts: ["alpha", "beta", "gamma", "delta"], losses: ["0.1,0.4,0.9,0.2", "0.2,0.3,0.8,0.4", "0.0,0.5,1.0,0.3"], rate: 0.5 })));
    const g = gate({ question: "finish multiplicative-weights?" });
    const status = multiplicativeWeights({ name: "main", op: "query", probe: "alpha" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
