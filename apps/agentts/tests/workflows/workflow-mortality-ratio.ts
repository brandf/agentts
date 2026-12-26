// mortality-ratio trap test workflow (sequence 2026-12-25as slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  mortalityRatio,
  type MortalityRatioResult,
  type MortalityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MortalityRatioInput { mode: string; label: string }
export interface MortalityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MortalityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MortalityRatioInput,
): MortalityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(mortalityRatio({ name: "main", op: "configure", mortalityfigures: [40, 1000, 25] })));
    lines.push(describe(mortalityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(mortalityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(mortalityRatio({ name: "main", op: "configure", mortalityfigures: [40, 1000, 25] })));
    lines.push(attempt("bad-op", () => mortalityRatio({ name: "main", op: "peek" } as unknown as MortalityRatioSpec)));
    lines.push(attempt("reconfigure", () => mortalityRatio({ name: "main", op: "configure", mortalityfigures: [40, 1000, 25] })));
    lines.push(attempt("query-before-configure", () => mortalityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-mortalityfigures", () => mortalityRatio({ name: "other", op: "configure", mortalityfigures: [] } as unknown as MortalityRatioSpec)));
    lines.push(attempt("bad-probe", () => mortalityRatio({ name: "main", op: "query", probe: 0 } as unknown as MortalityRatioSpec)));
    lines.push(attempt("mortalityfigures-on-query", () => mortalityRatio({ name: "main", op: "query", mortalityfigures: [40, 1000, 25], probe: 1 } as unknown as MortalityRatioSpec)));
    lines.push(attempt("secret-name", () => mortalityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => mortalityRatio({ name: "main", op: "status", password: "x" } as unknown as MortalityRatioSpec)));
    lines.push(attempt("unknown-field", () => mortalityRatio({ name: "main", op: "status", retries: 3 } as unknown as MortalityRatioSpec)));
    lines.push(`clean ${describe(mortalityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(mortalityRatio({ name: "main", op: "configure", mortalityfigures: [40, 1000, 25] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MortalityRatioSpec, MortalityRatioResult>("mortalityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MortalityRatioSpec, MortalityRatioResult>("mortalityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-mortalityfigures", () =>
      trap<MortalityRatioSpec, MortalityRatioResult>("mortalityRatio", { name: "other", op: "configure", mortalityfigures: [] })));
    lines.push(`clean ${describe(mortalityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(mortalityRatio({ name: "main", op: "configure", mortalityfigures: [40, 1000, 25] })));
    const g = gate({ question: "finish mortality-ratio?" });
    const status = mortalityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
