// successive-halving trap test workflow (PM
// 2026-12-24g slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  successiveHalving,
  type SuccessiveHalvingResult,
  type SuccessiveHalvingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SuccessiveHalvingInput { mode: string; label: string }
export interface SuccessiveHalvingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SuccessiveHalvingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SuccessiveHalvingInput,
): SuccessiveHalvingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(successiveHalving({ name: "main", op: "configure", arms: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], scores: [0.9, 0.4, 0.7, 0.2, 0.8, 0.5], budget: 120 })));
    lines.push(describe(successiveHalving({ name: "main", op: "query", probe: "epsilon" })));
    lines.push(describe(successiveHalving({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(successiveHalving({ name: "main", op: "configure", arms: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], scores: [0.9, 0.4, 0.7, 0.2, 0.8, 0.5], budget: 120 })));
    lines.push(attempt("bad-op", () => successiveHalving({ name: "main", op: "peek" } as unknown as SuccessiveHalvingSpec)));
    lines.push(attempt("reconfigure", () => successiveHalving({ name: "main", op: "configure", arms: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], scores: [0.9, 0.4, 0.7, 0.2, 0.8, 0.5], budget: 120 })));
    lines.push(attempt("query-before-configure", () => successiveHalving({ name: "fresh", op: "query", probe: "epsilon" })));
    lines.push(attempt("bad-arms", () => successiveHalving({ name: "other", op: "configure", arms: ["alpha", "alpha"], scores: [0.9, 0.4], budget: 120 })));
    lines.push(attempt("bad-scores", () => successiveHalving({ name: "other", op: "configure", arms: ["alpha", "beta"], scores: [0.9], budget: 120 })));
    lines.push(attempt("bad-budget", () => successiveHalving({ name: "other", op: "configure", arms: ["alpha", "beta"], scores: [0.9, 0.4], budget: 0 })));
    lines.push(attempt("bad-probe", () => successiveHalving({ name: "main", op: "query", probe: "omega" })));
    lines.push(attempt("arms-on-query", () => successiveHalving({ name: "main", op: "query", arms: ["alpha", "beta"], probe: "alpha" })));
    lines.push(attempt("secret-name", () => successiveHalving({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => successiveHalving({ name: "main", op: "status", password: "x" } as unknown as SuccessiveHalvingSpec)));
    lines.push(attempt("unknown-field", () => successiveHalving({ name: "main", op: "status", retries: 3 } as unknown as SuccessiveHalvingSpec)));
    lines.push(`clean ${describe(successiveHalving({ name: "main", op: "query", probe: "epsilon" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(successiveHalving({ name: "main", op: "configure", arms: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], scores: [0.9, 0.4, 0.7, 0.2, 0.8, 0.5], budget: 120 })));
    lines.push(attempt("direct-garbage", () =>
      trap<SuccessiveHalvingSpec, SuccessiveHalvingResult>("successiveHalving", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SuccessiveHalvingSpec, SuccessiveHalvingResult>("successiveHalving", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-budget", () =>
      trap<SuccessiveHalvingSpec, SuccessiveHalvingResult>("successiveHalving", { name: "other", op: "configure", arms: ["alpha", "beta"], scores: [0.9, 0.4], budget: 0 })));
    lines.push(`clean ${describe(successiveHalving({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(successiveHalving({ name: "main", op: "configure", arms: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], scores: [0.9, 0.4, 0.7, 0.2, 0.8, 0.5], budget: 120 })));
    const g = gate({ question: "finish successive-halving?" });
    const status = successiveHalving({ name: "main", op: "query", probe: "epsilon" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
