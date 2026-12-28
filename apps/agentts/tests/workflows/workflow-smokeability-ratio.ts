// smokeability-ratio trap test workflow (sequence 2026-12-25df slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  smokeabilityRatio,
  type SmokeabilityRatioResult,
  type SmokeabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SmokeabilityRatioInput { mode: string; label: string }
export interface SmokeabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SmokeabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SmokeabilityRatioInput,
): SmokeabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(smokeabilityRatio({ name: "main", op: "configure", smokeabilityfigures: [670, 1000, 310] })));
    lines.push(describe(smokeabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(smokeabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(smokeabilityRatio({ name: "main", op: "configure", smokeabilityfigures: [670, 1000, 310] })));
    lines.push(attempt("bad-op", () => smokeabilityRatio({ name: "main", op: "peek" } as unknown as SmokeabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => smokeabilityRatio({ name: "main", op: "configure", smokeabilityfigures: [670, 1000, 310] })));
    lines.push(attempt("query-before-configure", () => smokeabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-smokeabilityfigures", () => smokeabilityRatio({ name: "other", op: "configure", smokeabilityfigures: [] } as unknown as SmokeabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => smokeabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SmokeabilityRatioSpec)));
    lines.push(attempt("smokeabilityfigures-on-query", () => smokeabilityRatio({ name: "main", op: "query", smokeabilityfigures: [670, 1000, 310], probe: 1 } as unknown as SmokeabilityRatioSpec)));
    lines.push(attempt("secret-name", () => smokeabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => smokeabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SmokeabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => smokeabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SmokeabilityRatioSpec)));
    lines.push(`clean ${describe(smokeabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(smokeabilityRatio({ name: "main", op: "configure", smokeabilityfigures: [670, 1000, 310] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SmokeabilityRatioSpec, SmokeabilityRatioResult>("smokeabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SmokeabilityRatioSpec, SmokeabilityRatioResult>("smokeabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-smokeabilityfigures", () =>
      trap<SmokeabilityRatioSpec, SmokeabilityRatioResult>("smokeabilityRatio", { name: "other", op: "configure", smokeabilityfigures: [] })));
    lines.push(`clean ${describe(smokeabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(smokeabilityRatio({ name: "main", op: "configure", smokeabilityfigures: [670, 1000, 310] })));
    const g = gate({ question: "finish smokeability-ratio?" });
    const status = smokeabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
