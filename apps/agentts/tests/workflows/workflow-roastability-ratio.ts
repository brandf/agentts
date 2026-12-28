// roastability-ratio trap test workflow (sequence 2026-12-25dc slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  roastabilityRatio,
  type RoastabilityRatioResult,
  type RoastabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RoastabilityRatioInput { mode: string; label: string }
export interface RoastabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RoastabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RoastabilityRatioInput,
): RoastabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(roastabilityRatio({ name: "main", op: "configure", roastabilityfigures: [740, 1000, 350] })));
    lines.push(describe(roastabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(roastabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(roastabilityRatio({ name: "main", op: "configure", roastabilityfigures: [740, 1000, 350] })));
    lines.push(attempt("bad-op", () => roastabilityRatio({ name: "main", op: "peek" } as unknown as RoastabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => roastabilityRatio({ name: "main", op: "configure", roastabilityfigures: [740, 1000, 350] })));
    lines.push(attempt("query-before-configure", () => roastabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-roastabilityfigures", () => roastabilityRatio({ name: "other", op: "configure", roastabilityfigures: [] } as unknown as RoastabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => roastabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RoastabilityRatioSpec)));
    lines.push(attempt("roastabilityfigures-on-query", () => roastabilityRatio({ name: "main", op: "query", roastabilityfigures: [740, 1000, 350], probe: 1 } as unknown as RoastabilityRatioSpec)));
    lines.push(attempt("secret-name", () => roastabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => roastabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RoastabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => roastabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RoastabilityRatioSpec)));
    lines.push(`clean ${describe(roastabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(roastabilityRatio({ name: "main", op: "configure", roastabilityfigures: [740, 1000, 350] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RoastabilityRatioSpec, RoastabilityRatioResult>("roastabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RoastabilityRatioSpec, RoastabilityRatioResult>("roastabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-roastabilityfigures", () =>
      trap<RoastabilityRatioSpec, RoastabilityRatioResult>("roastabilityRatio", { name: "other", op: "configure", roastabilityfigures: [] })));
    lines.push(`clean ${describe(roastabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(roastabilityRatio({ name: "main", op: "configure", roastabilityfigures: [740, 1000, 350] })));
    const g = gate({ question: "finish roastability-ratio?" });
    const status = roastabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
