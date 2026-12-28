// storageability-ratio trap test workflow (sequence 2026-12-25cz slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  storageabilityRatio,
  type StorageabilityRatioResult,
  type StorageabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StorageabilityRatioInput { mode: string; label: string }
export interface StorageabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: StorageabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: StorageabilityRatioInput,
): StorageabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(storageabilityRatio({ name: "main", op: "configure", storageabilityfigures: [930, 1000, 610] })));
    lines.push(describe(storageabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(storageabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(storageabilityRatio({ name: "main", op: "configure", storageabilityfigures: [930, 1000, 610] })));
    lines.push(attempt("bad-op", () => storageabilityRatio({ name: "main", op: "peek" } as unknown as StorageabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => storageabilityRatio({ name: "main", op: "configure", storageabilityfigures: [930, 1000, 610] })));
    lines.push(attempt("query-before-configure", () => storageabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-storageabilityfigures", () => storageabilityRatio({ name: "other", op: "configure", storageabilityfigures: [] } as unknown as StorageabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => storageabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as StorageabilityRatioSpec)));
    lines.push(attempt("storageabilityfigures-on-query", () => storageabilityRatio({ name: "main", op: "query", storageabilityfigures: [930, 1000, 610], probe: 1 } as unknown as StorageabilityRatioSpec)));
    lines.push(attempt("secret-name", () => storageabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => storageabilityRatio({ name: "main", op: "status", password: "x" } as unknown as StorageabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => storageabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as StorageabilityRatioSpec)));
    lines.push(`clean ${describe(storageabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(storageabilityRatio({ name: "main", op: "configure", storageabilityfigures: [930, 1000, 610] })));
    lines.push(attempt("direct-garbage", () =>
      trap<StorageabilityRatioSpec, StorageabilityRatioResult>("storageabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StorageabilityRatioSpec, StorageabilityRatioResult>("storageabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-storageabilityfigures", () =>
      trap<StorageabilityRatioSpec, StorageabilityRatioResult>("storageabilityRatio", { name: "other", op: "configure", storageabilityfigures: [] })));
    lines.push(`clean ${describe(storageabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(storageabilityRatio({ name: "main", op: "configure", storageabilityfigures: [930, 1000, 610] })));
    const g = gate({ question: "finish storageability-ratio?" });
    const status = storageabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
