// mergeability-ratio trap test workflow (sequence 2026-12-25bf slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  mergeabilityRatio,
  type MergeabilityRatioResult,
  type MergeabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MergeabilityRatioInput { mode: string; label: string }
export interface MergeabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MergeabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MergeabilityRatioInput,
): MergeabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(mergeabilityRatio({ name: "main", op: "configure", mergeabilityfigures: [740, 1000, 530] })));
    lines.push(describe(mergeabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(mergeabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(mergeabilityRatio({ name: "main", op: "configure", mergeabilityfigures: [740, 1000, 530] })));
    lines.push(attempt("bad-op", () => mergeabilityRatio({ name: "main", op: "peek" } as unknown as MergeabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => mergeabilityRatio({ name: "main", op: "configure", mergeabilityfigures: [740, 1000, 530] })));
    lines.push(attempt("query-before-configure", () => mergeabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-mergeabilityfigures", () => mergeabilityRatio({ name: "other", op: "configure", mergeabilityfigures: [] } as unknown as MergeabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => mergeabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MergeabilityRatioSpec)));
    lines.push(attempt("mergeabilityfigures-on-query", () => mergeabilityRatio({ name: "main", op: "query", mergeabilityfigures: [740, 1000, 530], probe: 1 } as unknown as MergeabilityRatioSpec)));
    lines.push(attempt("secret-name", () => mergeabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => mergeabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MergeabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => mergeabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MergeabilityRatioSpec)));
    lines.push(`clean ${describe(mergeabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(mergeabilityRatio({ name: "main", op: "configure", mergeabilityfigures: [740, 1000, 530] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MergeabilityRatioSpec, MergeabilityRatioResult>("mergeabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MergeabilityRatioSpec, MergeabilityRatioResult>("mergeabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-mergeabilityfigures", () =>
      trap<MergeabilityRatioSpec, MergeabilityRatioResult>("mergeabilityRatio", { name: "other", op: "configure", mergeabilityfigures: [] })));
    lines.push(`clean ${describe(mergeabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(mergeabilityRatio({ name: "main", op: "configure", mergeabilityfigures: [740, 1000, 530] })));
    const g = gate({ question: "finish mergeability-ratio?" });
    const status = mergeabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
