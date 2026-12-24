// hilbert-curve trap test workflow (PM
// 2026-12-24f slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hilbertCurve,
  type HilbertCurveResult,
  type HilbertCurveSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HilbertCurveInput { mode: string; label: string }
export interface HilbertCurveOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HilbertCurveResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HilbertCurveInput,
): HilbertCurveOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hilbertCurve({ name: "main", op: "configure", order: 3 })));
    lines.push(describe(hilbertCurve({ name: "main", op: "query", x: 5, y: 3 })));
    lines.push(describe(hilbertCurve({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hilbertCurve({ name: "main", op: "configure", order: 3 })));
    lines.push(attempt("bad-op", () => hilbertCurve({ name: "main", op: "peek" } as unknown as HilbertCurveSpec)));
    lines.push(attempt("reconfigure", () => hilbertCurve({ name: "main", op: "configure", order: 3 })));
    lines.push(attempt("query-before-configure", () => hilbertCurve({ name: "fresh", op: "query", x: 5, y: 3 })));
    lines.push(attempt("bad-order", () => hilbertCurve({ name: "other", op: "configure", order: 0 })));
    lines.push(attempt("bad-x", () => hilbertCurve({ name: "main", op: "query", x: 8, y: 0 })));
    lines.push(attempt("bad-y", () => hilbertCurve({ name: "main", op: "query", x: 0, y: 99 })));
    lines.push(attempt("order-on-query", () => hilbertCurve({ name: "main", op: "query", order: 3, x: 5, y: 3 })));
    lines.push(attempt("secret-name", () => hilbertCurve({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hilbertCurve({ name: "main", op: "status", password: "x" } as unknown as HilbertCurveSpec)));
    lines.push(attempt("unknown-field", () => hilbertCurve({ name: "main", op: "status", retries: 3 } as unknown as HilbertCurveSpec)));
    lines.push(`clean ${describe(hilbertCurve({ name: "main", op: "query", x: 5, y: 3 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hilbertCurve({ name: "main", op: "configure", order: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<HilbertCurveSpec, HilbertCurveResult>("hilbertCurve", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HilbertCurveSpec, HilbertCurveResult>("hilbertCurve", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-y", () =>
      trap<HilbertCurveSpec, HilbertCurveResult>("hilbertCurve", { name: "main", op: "query", x: 0, y: 99 })));
    lines.push(`clean ${describe(hilbertCurve({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hilbertCurve({ name: "main", op: "configure", order: 3 })));
    const g = gate({ question: "finish hilbert-curve?" });
    const status = hilbertCurve({ name: "main", op: "query", x: 5, y: 3 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
