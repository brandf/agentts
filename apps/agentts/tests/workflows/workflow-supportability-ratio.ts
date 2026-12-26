// supportability-ratio trap test workflow (sequence 2026-12-25bb slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  supportabilityRatio,
  type SupportabilityRatioResult,
  type SupportabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SupportabilityRatioInput { mode: string; label: string }
export interface SupportabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SupportabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SupportabilityRatioInput,
): SupportabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(supportabilityRatio({ name: "main", op: "configure", supportabilityfigures: [800, 1000, 680] })));
    lines.push(describe(supportabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(supportabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(supportabilityRatio({ name: "main", op: "configure", supportabilityfigures: [800, 1000, 680] })));
    lines.push(attempt("bad-op", () => supportabilityRatio({ name: "main", op: "peek" } as unknown as SupportabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => supportabilityRatio({ name: "main", op: "configure", supportabilityfigures: [800, 1000, 680] })));
    lines.push(attempt("query-before-configure", () => supportabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-supportabilityfigures", () => supportabilityRatio({ name: "other", op: "configure", supportabilityfigures: [] } as unknown as SupportabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => supportabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SupportabilityRatioSpec)));
    lines.push(attempt("supportabilityfigures-on-query", () => supportabilityRatio({ name: "main", op: "query", supportabilityfigures: [800, 1000, 680], probe: 1 } as unknown as SupportabilityRatioSpec)));
    lines.push(attempt("secret-name", () => supportabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => supportabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SupportabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => supportabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SupportabilityRatioSpec)));
    lines.push(`clean ${describe(supportabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(supportabilityRatio({ name: "main", op: "configure", supportabilityfigures: [800, 1000, 680] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SupportabilityRatioSpec, SupportabilityRatioResult>("supportabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SupportabilityRatioSpec, SupportabilityRatioResult>("supportabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-supportabilityfigures", () =>
      trap<SupportabilityRatioSpec, SupportabilityRatioResult>("supportabilityRatio", { name: "other", op: "configure", supportabilityfigures: [] })));
    lines.push(`clean ${describe(supportabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(supportabilityRatio({ name: "main", op: "configure", supportabilityfigures: [800, 1000, 680] })));
    const g = gate({ question: "finish supportability-ratio?" });
    const status = supportabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
