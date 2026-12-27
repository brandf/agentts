// forfeitability-ratio trap test workflow (sequence 2026-12-25cd slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  forfeitabilityRatio,
  type ForfeitabilityRatioResult,
  type ForfeitabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ForfeitabilityRatioInput { mode: string; label: string }
export interface ForfeitabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ForfeitabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ForfeitabilityRatioInput,
): ForfeitabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(forfeitabilityRatio({ name: "main", op: "configure", forfeitabilityfigures: [590, 1000, 290] })));
    lines.push(describe(forfeitabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(forfeitabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(forfeitabilityRatio({ name: "main", op: "configure", forfeitabilityfigures: [590, 1000, 290] })));
    lines.push(attempt("bad-op", () => forfeitabilityRatio({ name: "main", op: "peek" } as unknown as ForfeitabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => forfeitabilityRatio({ name: "main", op: "configure", forfeitabilityfigures: [590, 1000, 290] })));
    lines.push(attempt("query-before-configure", () => forfeitabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-forfeitabilityfigures", () => forfeitabilityRatio({ name: "other", op: "configure", forfeitabilityfigures: [] } as unknown as ForfeitabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => forfeitabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ForfeitabilityRatioSpec)));
    lines.push(attempt("forfeitabilityfigures-on-query", () => forfeitabilityRatio({ name: "main", op: "query", forfeitabilityfigures: [590, 1000, 290], probe: 1 } as unknown as ForfeitabilityRatioSpec)));
    lines.push(attempt("secret-name", () => forfeitabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => forfeitabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ForfeitabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => forfeitabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ForfeitabilityRatioSpec)));
    lines.push(`clean ${describe(forfeitabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(forfeitabilityRatio({ name: "main", op: "configure", forfeitabilityfigures: [590, 1000, 290] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ForfeitabilityRatioSpec, ForfeitabilityRatioResult>("forfeitabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ForfeitabilityRatioSpec, ForfeitabilityRatioResult>("forfeitabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-forfeitabilityfigures", () =>
      trap<ForfeitabilityRatioSpec, ForfeitabilityRatioResult>("forfeitabilityRatio", { name: "other", op: "configure", forfeitabilityfigures: [] })));
    lines.push(`clean ${describe(forfeitabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(forfeitabilityRatio({ name: "main", op: "configure", forfeitabilityfigures: [590, 1000, 290] })));
    const g = gate({ question: "finish forfeitability-ratio?" });
    const status = forfeitabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
