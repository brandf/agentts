// sortino-ratio trap test workflow (sequence 2026-12-25aa slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sortinoRatio,
  type SortinoRatioResult,
  type SortinoRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SortinoRatioInput { mode: string; label: string }
export interface SortinoRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SortinoRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SortinoRatioInput,
): SortinoRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sortinoRatio({ name: "main", op: "configure", downside: [0.14, 0.04, 0.08] })));
    lines.push(describe(sortinoRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sortinoRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sortinoRatio({ name: "main", op: "configure", downside: [0.14, 0.04, 0.08] })));
    lines.push(attempt("bad-op", () => sortinoRatio({ name: "main", op: "peek" } as unknown as SortinoRatioSpec)));
    lines.push(attempt("reconfigure", () => sortinoRatio({ name: "main", op: "configure", downside: [0.14, 0.04, 0.08] })));
    lines.push(attempt("query-before-configure", () => sortinoRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-downside", () => sortinoRatio({ name: "other", op: "configure", downside: [] } as unknown as SortinoRatioSpec)));
    lines.push(attempt("bad-probe", () => sortinoRatio({ name: "main", op: "query", probe: 0 } as unknown as SortinoRatioSpec)));
    lines.push(attempt("downside-on-query", () => sortinoRatio({ name: "main", op: "query", downside: [0.14, 0.04, 0.08], probe: 1 } as unknown as SortinoRatioSpec)));
    lines.push(attempt("secret-name", () => sortinoRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sortinoRatio({ name: "main", op: "status", password: "x" } as unknown as SortinoRatioSpec)));
    lines.push(attempt("unknown-field", () => sortinoRatio({ name: "main", op: "status", retries: 3 } as unknown as SortinoRatioSpec)));
    lines.push(`clean ${describe(sortinoRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sortinoRatio({ name: "main", op: "configure", downside: [0.14, 0.04, 0.08] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SortinoRatioSpec, SortinoRatioResult>("sortinoRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SortinoRatioSpec, SortinoRatioResult>("sortinoRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-downside", () =>
      trap<SortinoRatioSpec, SortinoRatioResult>("sortinoRatio", { name: "other", op: "configure", downside: [] })));
    lines.push(`clean ${describe(sortinoRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sortinoRatio({ name: "main", op: "configure", downside: [0.14, 0.04, 0.08] })));
    const g = gate({ question: "finish sortino-ratio?" });
    const status = sortinoRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
