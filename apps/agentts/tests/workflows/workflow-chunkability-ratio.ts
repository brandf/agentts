// chunkability-ratio trap test workflow (sequence 2026-12-25bu slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  chunkabilityRatio,
  type ChunkabilityRatioResult,
  type ChunkabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ChunkabilityRatioInput { mode: string; label: string }
export interface ChunkabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ChunkabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ChunkabilityRatioInput,
): ChunkabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(chunkabilityRatio({ name: "main", op: "configure", chunkabilityfigures: [640, 1000, 360] })));
    lines.push(describe(chunkabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(chunkabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(chunkabilityRatio({ name: "main", op: "configure", chunkabilityfigures: [640, 1000, 360] })));
    lines.push(attempt("bad-op", () => chunkabilityRatio({ name: "main", op: "peek" } as unknown as ChunkabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => chunkabilityRatio({ name: "main", op: "configure", chunkabilityfigures: [640, 1000, 360] })));
    lines.push(attempt("query-before-configure", () => chunkabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-chunkabilityfigures", () => chunkabilityRatio({ name: "other", op: "configure", chunkabilityfigures: [] } as unknown as ChunkabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => chunkabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ChunkabilityRatioSpec)));
    lines.push(attempt("chunkabilityfigures-on-query", () => chunkabilityRatio({ name: "main", op: "query", chunkabilityfigures: [640, 1000, 360], probe: 1 } as unknown as ChunkabilityRatioSpec)));
    lines.push(attempt("secret-name", () => chunkabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => chunkabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ChunkabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => chunkabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ChunkabilityRatioSpec)));
    lines.push(`clean ${describe(chunkabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(chunkabilityRatio({ name: "main", op: "configure", chunkabilityfigures: [640, 1000, 360] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ChunkabilityRatioSpec, ChunkabilityRatioResult>("chunkabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ChunkabilityRatioSpec, ChunkabilityRatioResult>("chunkabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-chunkabilityfigures", () =>
      trap<ChunkabilityRatioSpec, ChunkabilityRatioResult>("chunkabilityRatio", { name: "other", op: "configure", chunkabilityfigures: [] })));
    lines.push(`clean ${describe(chunkabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(chunkabilityRatio({ name: "main", op: "configure", chunkabilityfigures: [640, 1000, 360] })));
    const g = gate({ question: "finish chunkability-ratio?" });
    const status = chunkabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
