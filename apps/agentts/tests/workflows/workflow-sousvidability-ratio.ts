// sousvidability-ratio trap test workflow (sequence 2026-12-25df slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sousvidabilityRatio,
  type SousvidabilityRatioResult,
  type SousvidabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SousvidabilityRatioInput { mode: string; label: string }
export interface SousvidabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SousvidabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SousvidabilityRatioInput,
): SousvidabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sousvidabilityRatio({ name: "main", op: "configure", sousvidabilityfigures: [740, 1000, 390] })));
    lines.push(describe(sousvidabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sousvidabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sousvidabilityRatio({ name: "main", op: "configure", sousvidabilityfigures: [740, 1000, 390] })));
    lines.push(attempt("bad-op", () => sousvidabilityRatio({ name: "main", op: "peek" } as unknown as SousvidabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => sousvidabilityRatio({ name: "main", op: "configure", sousvidabilityfigures: [740, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => sousvidabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sousvidabilityfigures", () => sousvidabilityRatio({ name: "other", op: "configure", sousvidabilityfigures: [] } as unknown as SousvidabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => sousvidabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SousvidabilityRatioSpec)));
    lines.push(attempt("sousvidabilityfigures-on-query", () => sousvidabilityRatio({ name: "main", op: "query", sousvidabilityfigures: [740, 1000, 390], probe: 1 } as unknown as SousvidabilityRatioSpec)));
    lines.push(attempt("secret-name", () => sousvidabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sousvidabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SousvidabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => sousvidabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SousvidabilityRatioSpec)));
    lines.push(`clean ${describe(sousvidabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sousvidabilityRatio({ name: "main", op: "configure", sousvidabilityfigures: [740, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SousvidabilityRatioSpec, SousvidabilityRatioResult>("sousvidabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SousvidabilityRatioSpec, SousvidabilityRatioResult>("sousvidabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sousvidabilityfigures", () =>
      trap<SousvidabilityRatioSpec, SousvidabilityRatioResult>("sousvidabilityRatio", { name: "other", op: "configure", sousvidabilityfigures: [] })));
    lines.push(`clean ${describe(sousvidabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sousvidabilityRatio({ name: "main", op: "configure", sousvidabilityfigures: [740, 1000, 390] })));
    const g = gate({ question: "finish sousvidability-ratio?" });
    const status = sousvidabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
