// min-entropy trap test workflow (PM 2026-12-25p slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  minEntropy,
  type MinEntropyResult,
  type MinEntropySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MinEntropyInput { mode: string; label: string }
export interface MinEntropyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MinEntropyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MinEntropyInput,
): MinEntropyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(minEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2] })));
    lines.push(describe(minEntropy({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(minEntropy({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(minEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2] })));
    lines.push(attempt("bad-op", () => minEntropy({ name: "main", op: "peek" } as unknown as MinEntropySpec)));
    lines.push(attempt("reconfigure", () => minEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2] })));
    lines.push(attempt("query-before-configure", () => minEntropy({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-distribution", () => minEntropy({ name: "other", op: "configure", distribution: [1] } as unknown as MinEntropySpec)));
    lines.push(attempt("bad-probe", () => minEntropy({ name: "main", op: "query", probe: 0 } as unknown as MinEntropySpec)));
    lines.push(attempt("distribution-on-query", () => minEntropy({ name: "main", op: "query", distribution: [0.5, 0.3, 0.2], probe: 1 } as unknown as MinEntropySpec)));
    lines.push(attempt("secret-name", () => minEntropy({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => minEntropy({ name: "main", op: "status", password: "x" } as unknown as MinEntropySpec)));
    lines.push(attempt("unknown-field", () => minEntropy({ name: "main", op: "status", retries: 3 } as unknown as MinEntropySpec)));
    lines.push(`clean ${describe(minEntropy({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(minEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MinEntropySpec, MinEntropyResult>("minEntropy", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MinEntropySpec, MinEntropyResult>("minEntropy", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-distribution", () =>
      trap<MinEntropySpec, MinEntropyResult>("minEntropy", { name: "other", op: "configure", distribution: [1] })));
    lines.push(`clean ${describe(minEntropy({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(minEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2] })));
    const g = gate({ question: "finish min-entropy?" });
    const status = minEntropy({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
