// modularity-ratio trap test workflow (sequence 2026-12-25ba slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  modularityRatio,
  type ModularityRatioResult,
  type ModularityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ModularityRatioInput { mode: string; label: string }
export interface ModularityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ModularityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ModularityRatioInput,
): ModularityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(modularityRatio({ name: "main", op: "configure", modularityfigures: [880, 1000, 790] })));
    lines.push(describe(modularityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(modularityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(modularityRatio({ name: "main", op: "configure", modularityfigures: [880, 1000, 790] })));
    lines.push(attempt("bad-op", () => modularityRatio({ name: "main", op: "peek" } as unknown as ModularityRatioSpec)));
    lines.push(attempt("reconfigure", () => modularityRatio({ name: "main", op: "configure", modularityfigures: [880, 1000, 790] })));
    lines.push(attempt("query-before-configure", () => modularityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-modularityfigures", () => modularityRatio({ name: "other", op: "configure", modularityfigures: [] } as unknown as ModularityRatioSpec)));
    lines.push(attempt("bad-probe", () => modularityRatio({ name: "main", op: "query", probe: 0 } as unknown as ModularityRatioSpec)));
    lines.push(attempt("modularityfigures-on-query", () => modularityRatio({ name: "main", op: "query", modularityfigures: [880, 1000, 790], probe: 1 } as unknown as ModularityRatioSpec)));
    lines.push(attempt("secret-name", () => modularityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => modularityRatio({ name: "main", op: "status", password: "x" } as unknown as ModularityRatioSpec)));
    lines.push(attempt("unknown-field", () => modularityRatio({ name: "main", op: "status", retries: 3 } as unknown as ModularityRatioSpec)));
    lines.push(`clean ${describe(modularityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(modularityRatio({ name: "main", op: "configure", modularityfigures: [880, 1000, 790] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ModularityRatioSpec, ModularityRatioResult>("modularityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ModularityRatioSpec, ModularityRatioResult>("modularityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-modularityfigures", () =>
      trap<ModularityRatioSpec, ModularityRatioResult>("modularityRatio", { name: "other", op: "configure", modularityfigures: [] })));
    lines.push(`clean ${describe(modularityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(modularityRatio({ name: "main", op: "configure", modularityfigures: [880, 1000, 790] })));
    const g = gate({ question: "finish modularity-ratio?" });
    const status = modularityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
