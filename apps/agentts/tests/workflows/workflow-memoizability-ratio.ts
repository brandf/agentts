// memoizability-ratio trap test workflow (sequence 2026-12-25bh slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  memoizabilityRatio,
  type MemoizabilityRatioResult,
  type MemoizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MemoizabilityRatioInput { mode: string; label: string }
export interface MemoizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MemoizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MemoizabilityRatioInput,
): MemoizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(memoizabilityRatio({ name: "main", op: "configure", memoizabilityfigures: [720, 1000, 480] })));
    lines.push(describe(memoizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(memoizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(memoizabilityRatio({ name: "main", op: "configure", memoizabilityfigures: [720, 1000, 480] })));
    lines.push(attempt("bad-op", () => memoizabilityRatio({ name: "main", op: "peek" } as unknown as MemoizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => memoizabilityRatio({ name: "main", op: "configure", memoizabilityfigures: [720, 1000, 480] })));
    lines.push(attempt("query-before-configure", () => memoizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-memoizabilityfigures", () => memoizabilityRatio({ name: "other", op: "configure", memoizabilityfigures: [] } as unknown as MemoizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => memoizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MemoizabilityRatioSpec)));
    lines.push(attempt("memoizabilityfigures-on-query", () => memoizabilityRatio({ name: "main", op: "query", memoizabilityfigures: [720, 1000, 480], probe: 1 } as unknown as MemoizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => memoizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => memoizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MemoizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => memoizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MemoizabilityRatioSpec)));
    lines.push(`clean ${describe(memoizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(memoizabilityRatio({ name: "main", op: "configure", memoizabilityfigures: [720, 1000, 480] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MemoizabilityRatioSpec, MemoizabilityRatioResult>("memoizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MemoizabilityRatioSpec, MemoizabilityRatioResult>("memoizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-memoizabilityfigures", () =>
      trap<MemoizabilityRatioSpec, MemoizabilityRatioResult>("memoizabilityRatio", { name: "other", op: "configure", memoizabilityfigures: [] })));
    lines.push(`clean ${describe(memoizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(memoizabilityRatio({ name: "main", op: "configure", memoizabilityfigures: [720, 1000, 480] })));
    const g = gate({ question: "finish memoizability-ratio?" });
    const status = memoizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
