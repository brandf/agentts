// local-outlier-factor trap test workflow (PM
// 2026-12-24n slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  localOutlierFactor,
  type LocalOutlierFactorResult,
  type LocalOutlierFactorSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LocalOutlierFactorInput { mode: string; label: string }
export interface LocalOutlierFactorOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LocalOutlierFactorResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LocalOutlierFactorInput,
): LocalOutlierFactorOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(localOutlierFactor({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [10, 10]], neighbors: 2 })));
    lines.push(describe(localOutlierFactor({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(localOutlierFactor({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(localOutlierFactor({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [10, 10]], neighbors: 2 })));
    lines.push(attempt("bad-op", () => localOutlierFactor({ name: "main", op: "peek" } as unknown as LocalOutlierFactorSpec)));
    lines.push(attempt("reconfigure", () => localOutlierFactor({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [10, 10]], neighbors: 2 })));
    lines.push(attempt("query-before-configure", () => localOutlierFactor({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => localOutlierFactor({ name: "other", op: "configure", points: [[0, 0], [1], [2, 2], [3, 3]], neighbors: 2 } as unknown as LocalOutlierFactorSpec)));
    lines.push(attempt("bad-neighbors", () => localOutlierFactor({ name: "other", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1]], neighbors: 4 } as unknown as LocalOutlierFactorSpec)));
    lines.push(attempt("bad-probe", () => localOutlierFactor({ name: "main", op: "query", probe: 0 } as unknown as LocalOutlierFactorSpec)));
    lines.push(attempt("points-on-query", () => localOutlierFactor({ name: "main", op: "query", points: [[0, 0], [1, 1], [2, 2], [3, 3]], probe: 1 } as unknown as LocalOutlierFactorSpec)));
    lines.push(attempt("secret-name", () => localOutlierFactor({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => localOutlierFactor({ name: "main", op: "status", password: "x" } as unknown as LocalOutlierFactorSpec)));
    lines.push(attempt("unknown-field", () => localOutlierFactor({ name: "main", op: "status", retries: 3 } as unknown as LocalOutlierFactorSpec)));
    lines.push(`clean ${describe(localOutlierFactor({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(localOutlierFactor({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [10, 10]], neighbors: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<LocalOutlierFactorSpec, LocalOutlierFactorResult>("localOutlierFactor", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LocalOutlierFactorSpec, LocalOutlierFactorResult>("localOutlierFactor", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-neighbors", () =>
      trap<LocalOutlierFactorSpec, LocalOutlierFactorResult>("localOutlierFactor", { name: "other", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1]], neighbors: 0 })));
    lines.push(`clean ${describe(localOutlierFactor({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(localOutlierFactor({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [10, 10]], neighbors: 2 })));
    const g = gate({ question: "finish local-outlier-factor?" });
    const status = localOutlierFactor({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
