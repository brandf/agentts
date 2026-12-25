// tsallis-entropy trap test workflow (PM 2026-12-25o slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tsallisEntropy,
  type TsallisEntropyResult,
  type TsallisEntropySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TsallisEntropyInput { mode: string; label: string }
export interface TsallisEntropyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TsallisEntropyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TsallisEntropyInput,
): TsallisEntropyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tsallisEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2], tsallisorder: 2 })));
    lines.push(describe(tsallisEntropy({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(tsallisEntropy({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tsallisEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2], tsallisorder: 2 })));
    lines.push(attempt("bad-op", () => tsallisEntropy({ name: "main", op: "peek" } as unknown as TsallisEntropySpec)));
    lines.push(attempt("reconfigure", () => tsallisEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2], tsallisorder: 2 })));
    lines.push(attempt("query-before-configure", () => tsallisEntropy({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-distribution", () => tsallisEntropy({ name: "other", op: "configure", distribution: [1], tsallisorder: 2 } as unknown as TsallisEntropySpec)));
    lines.push(attempt("bad-tsallisorder", () => tsallisEntropy({ name: "other", op: "configure", distribution: [0.5, 0.3, 0.2], tsallisorder: 5 } as unknown as TsallisEntropySpec)));
    lines.push(attempt("bad-probe", () => tsallisEntropy({ name: "main", op: "query", probe: 0 } as unknown as TsallisEntropySpec)));
    lines.push(attempt("distribution-on-query", () => tsallisEntropy({ name: "main", op: "query", distribution: [0.5, 0.3, 0.2], probe: 1 } as unknown as TsallisEntropySpec)));
    lines.push(attempt("secret-name", () => tsallisEntropy({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tsallisEntropy({ name: "main", op: "status", password: "x" } as unknown as TsallisEntropySpec)));
    lines.push(attempt("unknown-field", () => tsallisEntropy({ name: "main", op: "status", retries: 3 } as unknown as TsallisEntropySpec)));
    lines.push(`clean ${describe(tsallisEntropy({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tsallisEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2], tsallisorder: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<TsallisEntropySpec, TsallisEntropyResult>("tsallisEntropy", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TsallisEntropySpec, TsallisEntropyResult>("tsallisEntropy", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-tsallisorder", () =>
      trap<TsallisEntropySpec, TsallisEntropyResult>("tsallisEntropy", { name: "other", op: "configure", distribution: [0.5, 0.3, 0.2], tsallisorder: 5 })));
    lines.push(`clean ${describe(tsallisEntropy({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tsallisEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2], tsallisorder: 2 })));
    const g = gate({ question: "finish tsallis-entropy?" });
    const status = tsallisEntropy({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
