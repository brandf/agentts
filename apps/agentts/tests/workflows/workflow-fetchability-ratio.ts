// fetchability-ratio trap test workflow (sequence 2026-12-25bv slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  fetchabilityRatio,
  type FetchabilityRatioResult,
  type FetchabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FetchabilityRatioInput { mode: string; label: string }
export interface FetchabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FetchabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FetchabilityRatioInput,
): FetchabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fetchabilityRatio({ name: "main", op: "configure", fetchabilityfigures: [880, 1000, 620] })));
    lines.push(describe(fetchabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(fetchabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fetchabilityRatio({ name: "main", op: "configure", fetchabilityfigures: [880, 1000, 620] })));
    lines.push(attempt("bad-op", () => fetchabilityRatio({ name: "main", op: "peek" } as unknown as FetchabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => fetchabilityRatio({ name: "main", op: "configure", fetchabilityfigures: [880, 1000, 620] })));
    lines.push(attempt("query-before-configure", () => fetchabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-fetchabilityfigures", () => fetchabilityRatio({ name: "other", op: "configure", fetchabilityfigures: [] } as unknown as FetchabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => fetchabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FetchabilityRatioSpec)));
    lines.push(attempt("fetchabilityfigures-on-query", () => fetchabilityRatio({ name: "main", op: "query", fetchabilityfigures: [880, 1000, 620], probe: 1 } as unknown as FetchabilityRatioSpec)));
    lines.push(attempt("secret-name", () => fetchabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => fetchabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FetchabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => fetchabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FetchabilityRatioSpec)));
    lines.push(`clean ${describe(fetchabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fetchabilityRatio({ name: "main", op: "configure", fetchabilityfigures: [880, 1000, 620] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FetchabilityRatioSpec, FetchabilityRatioResult>("fetchabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FetchabilityRatioSpec, FetchabilityRatioResult>("fetchabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-fetchabilityfigures", () =>
      trap<FetchabilityRatioSpec, FetchabilityRatioResult>("fetchabilityRatio", { name: "other", op: "configure", fetchabilityfigures: [] })));
    lines.push(`clean ${describe(fetchabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fetchabilityRatio({ name: "main", op: "configure", fetchabilityfigures: [880, 1000, 620] })));
    const g = gate({ question: "finish fetchability-ratio?" });
    const status = fetchabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
