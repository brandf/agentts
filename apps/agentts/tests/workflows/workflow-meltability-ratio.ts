// meltability-ratio trap test workflow (sequence 2026-12-25db slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  meltabilityRatio,
  type MeltabilityRatioResult,
  type MeltabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MeltabilityRatioInput { mode: string; label: string }
export interface MeltabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MeltabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MeltabilityRatioInput,
): MeltabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(meltabilityRatio({ name: "main", op: "configure", meltabilityfigures: [840, 1000, 510] })));
    lines.push(describe(meltabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(meltabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(meltabilityRatio({ name: "main", op: "configure", meltabilityfigures: [840, 1000, 510] })));
    lines.push(attempt("bad-op", () => meltabilityRatio({ name: "main", op: "peek" } as unknown as MeltabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => meltabilityRatio({ name: "main", op: "configure", meltabilityfigures: [840, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => meltabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-meltabilityfigures", () => meltabilityRatio({ name: "other", op: "configure", meltabilityfigures: [] } as unknown as MeltabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => meltabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MeltabilityRatioSpec)));
    lines.push(attempt("meltabilityfigures-on-query", () => meltabilityRatio({ name: "main", op: "query", meltabilityfigures: [840, 1000, 510], probe: 1 } as unknown as MeltabilityRatioSpec)));
    lines.push(attempt("secret-name", () => meltabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => meltabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MeltabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => meltabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MeltabilityRatioSpec)));
    lines.push(`clean ${describe(meltabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(meltabilityRatio({ name: "main", op: "configure", meltabilityfigures: [840, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MeltabilityRatioSpec, MeltabilityRatioResult>("meltabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MeltabilityRatioSpec, MeltabilityRatioResult>("meltabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-meltabilityfigures", () =>
      trap<MeltabilityRatioSpec, MeltabilityRatioResult>("meltabilityRatio", { name: "other", op: "configure", meltabilityfigures: [] })));
    lines.push(`clean ${describe(meltabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(meltabilityRatio({ name: "main", op: "configure", meltabilityfigures: [840, 1000, 510] })));
    const g = gate({ question: "finish meltability-ratio?" });
    const status = meltabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
