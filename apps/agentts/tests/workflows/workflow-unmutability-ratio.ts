// unmutability-ratio trap test workflow (sequence 2026-12-25bp slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  unmutabilityRatio,
  type UnmutabilityRatioResult,
  type UnmutabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UnmutabilityRatioInput { mode: string; label: string }
export interface UnmutabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UnmutabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: UnmutabilityRatioInput,
): UnmutabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(unmutabilityRatio({ name: "main", op: "configure", unmutabilityfigures: [730, 1000, 480] })));
    lines.push(describe(unmutabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(unmutabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(unmutabilityRatio({ name: "main", op: "configure", unmutabilityfigures: [730, 1000, 480] })));
    lines.push(attempt("bad-op", () => unmutabilityRatio({ name: "main", op: "peek" } as unknown as UnmutabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => unmutabilityRatio({ name: "main", op: "configure", unmutabilityfigures: [730, 1000, 480] })));
    lines.push(attempt("query-before-configure", () => unmutabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-unmutabilityfigures", () => unmutabilityRatio({ name: "other", op: "configure", unmutabilityfigures: [] } as unknown as UnmutabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => unmutabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as UnmutabilityRatioSpec)));
    lines.push(attempt("unmutabilityfigures-on-query", () => unmutabilityRatio({ name: "main", op: "query", unmutabilityfigures: [730, 1000, 480], probe: 1 } as unknown as UnmutabilityRatioSpec)));
    lines.push(attempt("secret-name", () => unmutabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => unmutabilityRatio({ name: "main", op: "status", password: "x" } as unknown as UnmutabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => unmutabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as UnmutabilityRatioSpec)));
    lines.push(`clean ${describe(unmutabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(unmutabilityRatio({ name: "main", op: "configure", unmutabilityfigures: [730, 1000, 480] })));
    lines.push(attempt("direct-garbage", () =>
      trap<UnmutabilityRatioSpec, UnmutabilityRatioResult>("unmutabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UnmutabilityRatioSpec, UnmutabilityRatioResult>("unmutabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-unmutabilityfigures", () =>
      trap<UnmutabilityRatioSpec, UnmutabilityRatioResult>("unmutabilityRatio", { name: "other", op: "configure", unmutabilityfigures: [] })));
    lines.push(`clean ${describe(unmutabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(unmutabilityRatio({ name: "main", op: "configure", unmutabilityfigures: [730, 1000, 480] })));
    const g = gate({ question: "finish unmutability-ratio?" });
    const status = unmutabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
