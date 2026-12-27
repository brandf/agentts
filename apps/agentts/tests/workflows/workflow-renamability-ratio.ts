// renamability-ratio trap test workflow (sequence 2026-12-25bq slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  renamabilityRatio,
  type RenamabilityRatioResult,
  type RenamabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RenamabilityRatioInput { mode: string; label: string }
export interface RenamabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RenamabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RenamabilityRatioInput,
): RenamabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(renamabilityRatio({ name: "main", op: "configure", renamabilityfigures: [800, 1000, 520] })));
    lines.push(describe(renamabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(renamabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(renamabilityRatio({ name: "main", op: "configure", renamabilityfigures: [800, 1000, 520] })));
    lines.push(attempt("bad-op", () => renamabilityRatio({ name: "main", op: "peek" } as unknown as RenamabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => renamabilityRatio({ name: "main", op: "configure", renamabilityfigures: [800, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => renamabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-renamabilityfigures", () => renamabilityRatio({ name: "other", op: "configure", renamabilityfigures: [] } as unknown as RenamabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => renamabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RenamabilityRatioSpec)));
    lines.push(attempt("renamabilityfigures-on-query", () => renamabilityRatio({ name: "main", op: "query", renamabilityfigures: [800, 1000, 520], probe: 1 } as unknown as RenamabilityRatioSpec)));
    lines.push(attempt("secret-name", () => renamabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => renamabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RenamabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => renamabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RenamabilityRatioSpec)));
    lines.push(`clean ${describe(renamabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(renamabilityRatio({ name: "main", op: "configure", renamabilityfigures: [800, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RenamabilityRatioSpec, RenamabilityRatioResult>("renamabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RenamabilityRatioSpec, RenamabilityRatioResult>("renamabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-renamabilityfigures", () =>
      trap<RenamabilityRatioSpec, RenamabilityRatioResult>("renamabilityRatio", { name: "other", op: "configure", renamabilityfigures: [] })));
    lines.push(`clean ${describe(renamabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(renamabilityRatio({ name: "main", op: "configure", renamabilityfigures: [800, 1000, 520] })));
    const g = gate({ question: "finish renamability-ratio?" });
    const status = renamabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
