// alignability-ratio trap test workflow (sequence 2026-12-25ca slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  alignabilityRatio,
  type AlignabilityRatioResult,
  type AlignabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AlignabilityRatioInput { mode: string; label: string }
export interface AlignabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AlignabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AlignabilityRatioInput,
): AlignabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(alignabilityRatio({ name: "main", op: "configure", alignabilityfigures: [680, 1000, 390] })));
    lines.push(describe(alignabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(alignabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(alignabilityRatio({ name: "main", op: "configure", alignabilityfigures: [680, 1000, 390] })));
    lines.push(attempt("bad-op", () => alignabilityRatio({ name: "main", op: "peek" } as unknown as AlignabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => alignabilityRatio({ name: "main", op: "configure", alignabilityfigures: [680, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => alignabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-alignabilityfigures", () => alignabilityRatio({ name: "other", op: "configure", alignabilityfigures: [] } as unknown as AlignabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => alignabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AlignabilityRatioSpec)));
    lines.push(attempt("alignabilityfigures-on-query", () => alignabilityRatio({ name: "main", op: "query", alignabilityfigures: [680, 1000, 390], probe: 1 } as unknown as AlignabilityRatioSpec)));
    lines.push(attempt("secret-name", () => alignabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => alignabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AlignabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => alignabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AlignabilityRatioSpec)));
    lines.push(`clean ${describe(alignabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(alignabilityRatio({ name: "main", op: "configure", alignabilityfigures: [680, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AlignabilityRatioSpec, AlignabilityRatioResult>("alignabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AlignabilityRatioSpec, AlignabilityRatioResult>("alignabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alignabilityfigures", () =>
      trap<AlignabilityRatioSpec, AlignabilityRatioResult>("alignabilityRatio", { name: "other", op: "configure", alignabilityfigures: [] })));
    lines.push(`clean ${describe(alignabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(alignabilityRatio({ name: "main", op: "configure", alignabilityfigures: [680, 1000, 390] })));
    const g = gate({ question: "finish alignability-ratio?" });
    const status = alignabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
