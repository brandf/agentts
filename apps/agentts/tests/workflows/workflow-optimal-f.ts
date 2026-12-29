// optimal-f trap test workflow (sequence 2026-12-29f slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  optimalF,
  type OptimalFResult,
  type OptimalFSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OptimalFInput { mode: string; label: string }
export interface OptimalFOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OptimalFResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: OptimalFInput,
): OptimalFOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(optimalF({ name: "main", op: "configure", optimalffigures: [0.6, 2] })));
    lines.push(describe(optimalF({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(optimalF({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(optimalF({ name: "main", op: "configure", optimalffigures: [0.6, 2] })));
    lines.push(attempt("bad-op", () => optimalF({ name: "main", op: "peek" } as unknown as OptimalFSpec)));
    lines.push(attempt("reconfigure", () => optimalF({ name: "main", op: "configure", optimalffigures: [0.6, 2] })));
    lines.push(attempt("query-before-configure", () => optimalF({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-optimalffigures", () => optimalF({ name: "other", op: "configure", optimalffigures: [] } as unknown as OptimalFSpec)));
    lines.push(attempt("bad-probe", () => optimalF({ name: "main", op: "query", probe: 0 } as unknown as OptimalFSpec)));
    lines.push(attempt("optimalffigures-on-query", () => optimalF({ name: "main", op: "query", optimalffigures: [0.6, 2], probe: 1 } as unknown as OptimalFSpec)));
    lines.push(attempt("secret-name", () => optimalF({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => optimalF({ name: "main", op: "status", password: "x" } as unknown as OptimalFSpec)));
    lines.push(attempt("unknown-field", () => optimalF({ name: "main", op: "status", retries: 3 } as unknown as OptimalFSpec)));
    lines.push(`clean ${describe(optimalF({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(optimalF({ name: "main", op: "configure", optimalffigures: [0.6, 2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<OptimalFSpec, OptimalFResult>("optimalF", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OptimalFSpec, OptimalFResult>("optimalF", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-optimalffigures", () =>
      trap<OptimalFSpec, OptimalFResult>("optimalF", { name: "other", op: "configure", optimalffigures: [] })));
    lines.push(`clean ${describe(optimalF({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(optimalF({ name: "main", op: "configure", optimalffigures: [0.6, 2] })));
    const g = gate({ question: "finish optimal-f?" });
    const status = optimalF({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
