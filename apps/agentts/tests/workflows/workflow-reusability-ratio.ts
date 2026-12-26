// reusability-ratio trap test workflow (sequence 2026-12-25ba slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reusabilityRatio,
  type ReusabilityRatioResult,
  type ReusabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReusabilityRatioInput { mode: string; label: string }
export interface ReusabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReusabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReusabilityRatioInput,
): ReusabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reusabilityRatio({ name: "main", op: "configure", reusabilityfigures: [740, 1000, 620] })));
    lines.push(describe(reusabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reusabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reusabilityRatio({ name: "main", op: "configure", reusabilityfigures: [740, 1000, 620] })));
    lines.push(attempt("bad-op", () => reusabilityRatio({ name: "main", op: "peek" } as unknown as ReusabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => reusabilityRatio({ name: "main", op: "configure", reusabilityfigures: [740, 1000, 620] })));
    lines.push(attempt("query-before-configure", () => reusabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reusabilityfigures", () => reusabilityRatio({ name: "other", op: "configure", reusabilityfigures: [] } as unknown as ReusabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => reusabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ReusabilityRatioSpec)));
    lines.push(attempt("reusabilityfigures-on-query", () => reusabilityRatio({ name: "main", op: "query", reusabilityfigures: [740, 1000, 620], probe: 1 } as unknown as ReusabilityRatioSpec)));
    lines.push(attempt("secret-name", () => reusabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reusabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ReusabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => reusabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ReusabilityRatioSpec)));
    lines.push(`clean ${describe(reusabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reusabilityRatio({ name: "main", op: "configure", reusabilityfigures: [740, 1000, 620] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReusabilityRatioSpec, ReusabilityRatioResult>("reusabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReusabilityRatioSpec, ReusabilityRatioResult>("reusabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reusabilityfigures", () =>
      trap<ReusabilityRatioSpec, ReusabilityRatioResult>("reusabilityRatio", { name: "other", op: "configure", reusabilityfigures: [] })));
    lines.push(`clean ${describe(reusabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reusabilityRatio({ name: "main", op: "configure", reusabilityfigures: [740, 1000, 620] })));
    const g = gate({ question: "finish reusability-ratio?" });
    const status = reusabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
