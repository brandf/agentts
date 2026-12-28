// capitalizability-ratio trap test workflow (sequence 2026-12-25cm slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  capitalizabilityRatio,
  type CapitalizabilityRatioResult,
  type CapitalizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CapitalizabilityRatioInput { mode: string; label: string }
export interface CapitalizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CapitalizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CapitalizabilityRatioInput,
): CapitalizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(capitalizabilityRatio({ name: "main", op: "configure", capitalizabilityfigures: [590, 1000, 310] })));
    lines.push(describe(capitalizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(capitalizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(capitalizabilityRatio({ name: "main", op: "configure", capitalizabilityfigures: [590, 1000, 310] })));
    lines.push(attempt("bad-op", () => capitalizabilityRatio({ name: "main", op: "peek" } as unknown as CapitalizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => capitalizabilityRatio({ name: "main", op: "configure", capitalizabilityfigures: [590, 1000, 310] })));
    lines.push(attempt("query-before-configure", () => capitalizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-capitalizabilityfigures", () => capitalizabilityRatio({ name: "other", op: "configure", capitalizabilityfigures: [] } as unknown as CapitalizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => capitalizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CapitalizabilityRatioSpec)));
    lines.push(attempt("capitalizabilityfigures-on-query", () => capitalizabilityRatio({ name: "main", op: "query", capitalizabilityfigures: [590, 1000, 310], probe: 1 } as unknown as CapitalizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => capitalizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => capitalizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CapitalizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => capitalizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CapitalizabilityRatioSpec)));
    lines.push(`clean ${describe(capitalizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(capitalizabilityRatio({ name: "main", op: "configure", capitalizabilityfigures: [590, 1000, 310] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CapitalizabilityRatioSpec, CapitalizabilityRatioResult>("capitalizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CapitalizabilityRatioSpec, CapitalizabilityRatioResult>("capitalizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-capitalizabilityfigures", () =>
      trap<CapitalizabilityRatioSpec, CapitalizabilityRatioResult>("capitalizabilityRatio", { name: "other", op: "configure", capitalizabilityfigures: [] })));
    lines.push(`clean ${describe(capitalizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(capitalizabilityRatio({ name: "main", op: "configure", capitalizabilityfigures: [590, 1000, 310] })));
    const g = gate({ question: "finish capitalizability-ratio?" });
    const status = capitalizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
