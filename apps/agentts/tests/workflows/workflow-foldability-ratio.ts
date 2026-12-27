// foldability-ratio trap test workflow (sequence 2026-12-25bo slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  foldabilityRatio,
  type FoldabilityRatioResult,
  type FoldabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FoldabilityRatioInput { mode: string; label: string }
export interface FoldabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FoldabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FoldabilityRatioInput,
): FoldabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(foldabilityRatio({ name: "main", op: "configure", foldabilityfigures: [720, 1000, 460] })));
    lines.push(describe(foldabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(foldabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(foldabilityRatio({ name: "main", op: "configure", foldabilityfigures: [720, 1000, 460] })));
    lines.push(attempt("bad-op", () => foldabilityRatio({ name: "main", op: "peek" } as unknown as FoldabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => foldabilityRatio({ name: "main", op: "configure", foldabilityfigures: [720, 1000, 460] })));
    lines.push(attempt("query-before-configure", () => foldabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-foldabilityfigures", () => foldabilityRatio({ name: "other", op: "configure", foldabilityfigures: [] } as unknown as FoldabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => foldabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FoldabilityRatioSpec)));
    lines.push(attempt("foldabilityfigures-on-query", () => foldabilityRatio({ name: "main", op: "query", foldabilityfigures: [720, 1000, 460], probe: 1 } as unknown as FoldabilityRatioSpec)));
    lines.push(attempt("secret-name", () => foldabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => foldabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FoldabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => foldabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FoldabilityRatioSpec)));
    lines.push(`clean ${describe(foldabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(foldabilityRatio({ name: "main", op: "configure", foldabilityfigures: [720, 1000, 460] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FoldabilityRatioSpec, FoldabilityRatioResult>("foldabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FoldabilityRatioSpec, FoldabilityRatioResult>("foldabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-foldabilityfigures", () =>
      trap<FoldabilityRatioSpec, FoldabilityRatioResult>("foldabilityRatio", { name: "other", op: "configure", foldabilityfigures: [] })));
    lines.push(`clean ${describe(foldabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(foldabilityRatio({ name: "main", op: "configure", foldabilityfigures: [720, 1000, 460] })));
    const g = gate({ question: "finish foldability-ratio?" });
    const status = foldabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
