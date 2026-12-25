// mann-whitney trap test workflow (PM 2026-12-24w slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  mannWhitney,
  type MannWhitneyResult,
  type MannWhitneySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MannWhitneyInput { mode: string; label: string }
export interface MannWhitneyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MannWhitneyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MannWhitneyInput,
): MannWhitneyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(mannWhitney({ name: "main", op: "configure", groupA: [1, 2, 3, 5], groupB: [4, 6, 7, 8, 9], alpha: 0.05 })));
    lines.push(describe(mannWhitney({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(mannWhitney({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(mannWhitney({ name: "main", op: "configure", groupA: [1, 2, 3, 5], groupB: [4, 6, 7, 8, 9], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => mannWhitney({ name: "main", op: "peek" } as unknown as MannWhitneySpec)));
    lines.push(attempt("reconfigure", () => mannWhitney({ name: "main", op: "configure", groupA: [1, 2, 3, 5], groupB: [4, 6, 7, 8, 9], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => mannWhitney({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => mannWhitney({ name: "other", op: "configure", groupA: [1], groupB: [4, 6, 7, 8, 9], alpha: 0.05 } as unknown as MannWhitneySpec)));
    lines.push(attempt("bad-groupB", () => mannWhitney({ name: "other", op: "configure", groupA: [1, 2, 3, 5], groupB: [4], alpha: 0.05 } as unknown as MannWhitneySpec)));
    lines.push(attempt("bad-alpha", () => mannWhitney({ name: "other", op: "configure", groupA: [1, 2, 3, 5], groupB: [4, 6, 7, 8, 9], alpha: 0 } as unknown as MannWhitneySpec)));
    lines.push(attempt("bad-probe", () => mannWhitney({ name: "main", op: "query", probe: 0 } as unknown as MannWhitneySpec)));
    lines.push(attempt("groupA-on-query", () => mannWhitney({ name: "main", op: "query", groupA: [1, 2, 3, 5], probe: 1 } as unknown as MannWhitneySpec)));
    lines.push(attempt("secret-name", () => mannWhitney({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => mannWhitney({ name: "main", op: "status", password: "x" } as unknown as MannWhitneySpec)));
    lines.push(attempt("unknown-field", () => mannWhitney({ name: "main", op: "status", retries: 3 } as unknown as MannWhitneySpec)));
    lines.push(`clean ${describe(mannWhitney({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(mannWhitney({ name: "main", op: "configure", groupA: [1, 2, 3, 5], groupB: [4, 6, 7, 8, 9], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MannWhitneySpec, MannWhitneyResult>("mannWhitney", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MannWhitneySpec, MannWhitneyResult>("mannWhitney", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<MannWhitneySpec, MannWhitneyResult>("mannWhitney", { name: "other", op: "configure", groupA: [1, 2, 3, 5], groupB: [4, 6, 7, 8, 9], alpha: 0 })));
    lines.push(`clean ${describe(mannWhitney({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(mannWhitney({ name: "main", op: "configure", groupA: [1, 2, 3, 5], groupB: [4, 6, 7, 8, 9], alpha: 0.05 })));
    const g = gate({ question: "finish mann-whitney?" });
    const status = mannWhitney({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
