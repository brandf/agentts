// coalescent-ancestor-time trap test workflow (sequence 2026-12-25x slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  coalescentAncestorTime,
  type CoalescentAncestorTimeResult,
  type CoalescentAncestorTimeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CoalescentAncestorTimeInput { mode: string; label: string }
export interface CoalescentAncestorTimeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CoalescentAncestorTimeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CoalescentAncestorTimeInput,
): CoalescentAncestorTimeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(coalescentAncestorTime({ name: "main", op: "configure", sample: [100, 10] })));
    lines.push(describe(coalescentAncestorTime({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(coalescentAncestorTime({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(coalescentAncestorTime({ name: "main", op: "configure", sample: [100, 10] })));
    lines.push(attempt("bad-op", () => coalescentAncestorTime({ name: "main", op: "peek" } as unknown as CoalescentAncestorTimeSpec)));
    lines.push(attempt("reconfigure", () => coalescentAncestorTime({ name: "main", op: "configure", sample: [100, 10] })));
    lines.push(attempt("query-before-configure", () => coalescentAncestorTime({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sample", () => coalescentAncestorTime({ name: "other", op: "configure", sample: [] } as unknown as CoalescentAncestorTimeSpec)));
    lines.push(attempt("bad-probe", () => coalescentAncestorTime({ name: "main", op: "query", probe: 0 } as unknown as CoalescentAncestorTimeSpec)));
    lines.push(attempt("sample-on-query", () => coalescentAncestorTime({ name: "main", op: "query", sample: [100, 10], probe: 1 } as unknown as CoalescentAncestorTimeSpec)));
    lines.push(attempt("secret-name", () => coalescentAncestorTime({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => coalescentAncestorTime({ name: "main", op: "status", password: "x" } as unknown as CoalescentAncestorTimeSpec)));
    lines.push(attempt("unknown-field", () => coalescentAncestorTime({ name: "main", op: "status", retries: 3 } as unknown as CoalescentAncestorTimeSpec)));
    lines.push(`clean ${describe(coalescentAncestorTime({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(coalescentAncestorTime({ name: "main", op: "configure", sample: [100, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CoalescentAncestorTimeSpec, CoalescentAncestorTimeResult>("coalescentAncestorTime", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CoalescentAncestorTimeSpec, CoalescentAncestorTimeResult>("coalescentAncestorTime", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sample", () =>
      trap<CoalescentAncestorTimeSpec, CoalescentAncestorTimeResult>("coalescentAncestorTime", { name: "other", op: "configure", sample: [] })));
    lines.push(`clean ${describe(coalescentAncestorTime({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(coalescentAncestorTime({ name: "main", op: "configure", sample: [100, 10] })));
    const g = gate({ question: "finish coalescent-ancestor-time?" });
    const status = coalescentAncestorTime({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
