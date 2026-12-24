// monte-carlo trap test workflow (PM
// 2026-12-23u slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  monteCarlo,
  type MonteCarloResult,
  type MonteCarloSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MonteCarloInput { mode: string; label: string }
export interface MonteCarloOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MonteCarloResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:estimates=${r.estimates.join(";") || "-"}`;
}

export default function run(
  input: MonteCarloInput,
): MonteCarloOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(monteCarlo({ name: "pi", op: "configure", seed: 42, samples: 1000 })));
    lines.push(describe(monteCarlo({ name: "pi", op: "estimate" })));
    lines.push(describe(monteCarlo({ name: "pi", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(monteCarlo({ name: "pi", op: "configure", seed: 42, samples: 1000 })));
    lines.push(attempt("bad-op", () => monteCarlo({ name: "pi", op: "peek" } as unknown as MonteCarloSpec)));
    lines.push(attempt("reconfigure", () => monteCarlo({ name: "pi", op: "configure", seed: 1, samples: 10 })));
    lines.push(attempt("estimate-before-configure", () => monteCarlo({ name: "fresh", op: "estimate" })));
    lines.push(attempt("bad-samples", () => monteCarlo({ name: "other", op: "configure", seed: 1, samples: 0 })));
    lines.push(attempt("bad-seed", () => monteCarlo({ name: "other", op: "configure", seed: -1, samples: 10 })));
    lines.push(attempt("seed-on-estimate", () => monteCarlo({ name: "pi", op: "estimate", seed: 1 })));
    lines.push(attempt("secret-name", () => monteCarlo({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => monteCarlo({ name: "pi", op: "status", password: "x" } as unknown as MonteCarloSpec)));
    lines.push(attempt("unknown-field", () => monteCarlo({ name: "pi", op: "status", retries: 3 } as unknown as MonteCarloSpec)));
    lines.push(`clean ${describe(monteCarlo({ name: "pi", op: "estimate" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(monteCarlo({ name: "pi", op: "configure", seed: 42, samples: 1000 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MonteCarloSpec, MonteCarloResult>("monteCarlo", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MonteCarloSpec, MonteCarloResult>("monteCarlo", { name: "pi", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-samples", () =>
      trap<MonteCarloSpec, MonteCarloResult>("monteCarlo", { name: "other", op: "configure", seed: 1, samples: "many" })));
    lines.push(`clean ${describe(monteCarlo({ name: "pi", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(monteCarlo({ name: "pi", op: "configure", seed: 1, samples: 100 })));
    const g = gate({ question: "finish monte-carlo?" });
    const status = monteCarlo({ name: "pi", op: "estimate" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
