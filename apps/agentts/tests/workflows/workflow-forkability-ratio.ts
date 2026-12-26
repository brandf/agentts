// forkability-ratio trap test workflow (sequence 2026-12-25bf slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  forkabilityRatio,
  type ForkabilityRatioResult,
  type ForkabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ForkabilityRatioInput { mode: string; label: string }
export interface ForkabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ForkabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ForkabilityRatioInput,
): ForkabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(forkabilityRatio({ name: "main", op: "configure", forkabilityfigures: [680, 1000, 470] })));
    lines.push(describe(forkabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(forkabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(forkabilityRatio({ name: "main", op: "configure", forkabilityfigures: [680, 1000, 470] })));
    lines.push(attempt("bad-op", () => forkabilityRatio({ name: "main", op: "peek" } as unknown as ForkabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => forkabilityRatio({ name: "main", op: "configure", forkabilityfigures: [680, 1000, 470] })));
    lines.push(attempt("query-before-configure", () => forkabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-forkabilityfigures", () => forkabilityRatio({ name: "other", op: "configure", forkabilityfigures: [] } as unknown as ForkabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => forkabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ForkabilityRatioSpec)));
    lines.push(attempt("forkabilityfigures-on-query", () => forkabilityRatio({ name: "main", op: "query", forkabilityfigures: [680, 1000, 470], probe: 1 } as unknown as ForkabilityRatioSpec)));
    lines.push(attempt("secret-name", () => forkabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => forkabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ForkabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => forkabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ForkabilityRatioSpec)));
    lines.push(`clean ${describe(forkabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(forkabilityRatio({ name: "main", op: "configure", forkabilityfigures: [680, 1000, 470] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ForkabilityRatioSpec, ForkabilityRatioResult>("forkabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ForkabilityRatioSpec, ForkabilityRatioResult>("forkabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-forkabilityfigures", () =>
      trap<ForkabilityRatioSpec, ForkabilityRatioResult>("forkabilityRatio", { name: "other", op: "configure", forkabilityfigures: [] })));
    lines.push(`clean ${describe(forkabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(forkabilityRatio({ name: "main", op: "configure", forkabilityfigures: [680, 1000, 470] })));
    const g = gate({ question: "finish forkability-ratio?" });
    const status = forkabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
