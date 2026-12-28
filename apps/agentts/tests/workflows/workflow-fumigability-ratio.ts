// fumigability-ratio trap test workflow (sequence 2026-12-25cy slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  fumigabilityRatio,
  type FumigabilityRatioResult,
  type FumigabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FumigabilityRatioInput { mode: string; label: string }
export interface FumigabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FumigabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FumigabilityRatioInput,
): FumigabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fumigabilityRatio({ name: "main", op: "configure", fumigabilityfigures: [520, 1000, 180] })));
    lines.push(describe(fumigabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(fumigabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fumigabilityRatio({ name: "main", op: "configure", fumigabilityfigures: [520, 1000, 180] })));
    lines.push(attempt("bad-op", () => fumigabilityRatio({ name: "main", op: "peek" } as unknown as FumigabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => fumigabilityRatio({ name: "main", op: "configure", fumigabilityfigures: [520, 1000, 180] })));
    lines.push(attempt("query-before-configure", () => fumigabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-fumigabilityfigures", () => fumigabilityRatio({ name: "other", op: "configure", fumigabilityfigures: [] } as unknown as FumigabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => fumigabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FumigabilityRatioSpec)));
    lines.push(attempt("fumigabilityfigures-on-query", () => fumigabilityRatio({ name: "main", op: "query", fumigabilityfigures: [520, 1000, 180], probe: 1 } as unknown as FumigabilityRatioSpec)));
    lines.push(attempt("secret-name", () => fumigabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => fumigabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FumigabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => fumigabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FumigabilityRatioSpec)));
    lines.push(`clean ${describe(fumigabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fumigabilityRatio({ name: "main", op: "configure", fumigabilityfigures: [520, 1000, 180] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FumigabilityRatioSpec, FumigabilityRatioResult>("fumigabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FumigabilityRatioSpec, FumigabilityRatioResult>("fumigabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-fumigabilityfigures", () =>
      trap<FumigabilityRatioSpec, FumigabilityRatioResult>("fumigabilityRatio", { name: "other", op: "configure", fumigabilityfigures: [] })));
    lines.push(`clean ${describe(fumigabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fumigabilityRatio({ name: "main", op: "configure", fumigabilityfigures: [520, 1000, 180] })));
    const g = gate({ question: "finish fumigability-ratio?" });
    const status = fumigabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
