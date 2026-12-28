// narratability-ratio trap test workflow (sequence 2026-12-25cs slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  narratabilityRatio,
  type NarratabilityRatioResult,
  type NarratabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NarratabilityRatioInput { mode: string; label: string }
export interface NarratabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NarratabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NarratabilityRatioInput,
): NarratabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(narratabilityRatio({ name: "main", op: "configure", narratabilityfigures: [620, 1000, 350] })));
    lines.push(describe(narratabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(narratabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(narratabilityRatio({ name: "main", op: "configure", narratabilityfigures: [620, 1000, 350] })));
    lines.push(attempt("bad-op", () => narratabilityRatio({ name: "main", op: "peek" } as unknown as NarratabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => narratabilityRatio({ name: "main", op: "configure", narratabilityfigures: [620, 1000, 350] })));
    lines.push(attempt("query-before-configure", () => narratabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-narratabilityfigures", () => narratabilityRatio({ name: "other", op: "configure", narratabilityfigures: [] } as unknown as NarratabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => narratabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as NarratabilityRatioSpec)));
    lines.push(attempt("narratabilityfigures-on-query", () => narratabilityRatio({ name: "main", op: "query", narratabilityfigures: [620, 1000, 350], probe: 1 } as unknown as NarratabilityRatioSpec)));
    lines.push(attempt("secret-name", () => narratabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => narratabilityRatio({ name: "main", op: "status", password: "x" } as unknown as NarratabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => narratabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as NarratabilityRatioSpec)));
    lines.push(`clean ${describe(narratabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(narratabilityRatio({ name: "main", op: "configure", narratabilityfigures: [620, 1000, 350] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NarratabilityRatioSpec, NarratabilityRatioResult>("narratabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NarratabilityRatioSpec, NarratabilityRatioResult>("narratabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-narratabilityfigures", () =>
      trap<NarratabilityRatioSpec, NarratabilityRatioResult>("narratabilityRatio", { name: "other", op: "configure", narratabilityfigures: [] })));
    lines.push(`clean ${describe(narratabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(narratabilityRatio({ name: "main", op: "configure", narratabilityfigures: [620, 1000, 350] })));
    const g = gate({ question: "finish narratability-ratio?" });
    const status = narratabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
