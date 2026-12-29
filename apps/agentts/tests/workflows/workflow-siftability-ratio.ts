// siftability-ratio trap test workflow (sequence 2026-12-25dj slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  siftabilityRatio,
  type SiftabilityRatioResult,
  type SiftabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SiftabilityRatioInput { mode: string; label: string }
export interface SiftabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SiftabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SiftabilityRatioInput,
): SiftabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(siftabilityRatio({ name: "main", op: "configure", siftabilityfigures: [660, 1000, 380] })));
    lines.push(describe(siftabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(siftabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(siftabilityRatio({ name: "main", op: "configure", siftabilityfigures: [660, 1000, 380] })));
    lines.push(attempt("bad-op", () => siftabilityRatio({ name: "main", op: "peek" } as unknown as SiftabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => siftabilityRatio({ name: "main", op: "configure", siftabilityfigures: [660, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => siftabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-siftabilityfigures", () => siftabilityRatio({ name: "other", op: "configure", siftabilityfigures: [] } as unknown as SiftabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => siftabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SiftabilityRatioSpec)));
    lines.push(attempt("siftabilityfigures-on-query", () => siftabilityRatio({ name: "main", op: "query", siftabilityfigures: [660, 1000, 380], probe: 1 } as unknown as SiftabilityRatioSpec)));
    lines.push(attempt("secret-name", () => siftabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => siftabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SiftabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => siftabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SiftabilityRatioSpec)));
    lines.push(`clean ${describe(siftabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(siftabilityRatio({ name: "main", op: "configure", siftabilityfigures: [660, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SiftabilityRatioSpec, SiftabilityRatioResult>("siftabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SiftabilityRatioSpec, SiftabilityRatioResult>("siftabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-siftabilityfigures", () =>
      trap<SiftabilityRatioSpec, SiftabilityRatioResult>("siftabilityRatio", { name: "other", op: "configure", siftabilityfigures: [] })));
    lines.push(`clean ${describe(siftabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(siftabilityRatio({ name: "main", op: "configure", siftabilityfigures: [660, 1000, 380] })));
    const g = gate({ question: "finish siftability-ratio?" });
    const status = siftabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
