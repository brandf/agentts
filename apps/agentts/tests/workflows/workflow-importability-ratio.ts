// importability-ratio trap test workflow (sequence 2026-12-25bj slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  importabilityRatio,
  type ImportabilityRatioResult,
  type ImportabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ImportabilityRatioInput { mode: string; label: string }
export interface ImportabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ImportabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ImportabilityRatioInput,
): ImportabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(importabilityRatio({ name: "main", op: "configure", importabilityfigures: [660, 1000, 420] })));
    lines.push(describe(importabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(importabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(importabilityRatio({ name: "main", op: "configure", importabilityfigures: [660, 1000, 420] })));
    lines.push(attempt("bad-op", () => importabilityRatio({ name: "main", op: "peek" } as unknown as ImportabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => importabilityRatio({ name: "main", op: "configure", importabilityfigures: [660, 1000, 420] })));
    lines.push(attempt("query-before-configure", () => importabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-importabilityfigures", () => importabilityRatio({ name: "other", op: "configure", importabilityfigures: [] } as unknown as ImportabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => importabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ImportabilityRatioSpec)));
    lines.push(attempt("importabilityfigures-on-query", () => importabilityRatio({ name: "main", op: "query", importabilityfigures: [660, 1000, 420], probe: 1 } as unknown as ImportabilityRatioSpec)));
    lines.push(attempt("secret-name", () => importabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => importabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ImportabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => importabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ImportabilityRatioSpec)));
    lines.push(`clean ${describe(importabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(importabilityRatio({ name: "main", op: "configure", importabilityfigures: [660, 1000, 420] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ImportabilityRatioSpec, ImportabilityRatioResult>("importabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ImportabilityRatioSpec, ImportabilityRatioResult>("importabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-importabilityfigures", () =>
      trap<ImportabilityRatioSpec, ImportabilityRatioResult>("importabilityRatio", { name: "other", op: "configure", importabilityfigures: [] })));
    lines.push(`clean ${describe(importabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(importabilityRatio({ name: "main", op: "configure", importabilityfigures: [660, 1000, 420] })));
    const g = gate({ question: "finish importability-ratio?" });
    const status = importabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
