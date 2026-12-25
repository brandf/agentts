// cubic-spline trap test workflow (PM
// 2026-12-24m slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cubicSpline,
  type CubicSplineResult,
  type CubicSplineSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CubicSplineInput { mode: string; label: string }
export interface CubicSplineOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CubicSplineResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CubicSplineInput,
): CubicSplineOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cubicSpline({ name: "main", op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0, 1], points: [0.5, 1.5, 2.5] })));
    lines.push(describe(cubicSpline({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cubicSpline({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cubicSpline({ name: "main", op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0, 1], points: [0.5, 1.5, 2.5] })));
    lines.push(attempt("bad-op", () => cubicSpline({ name: "main", op: "peek" } as unknown as CubicSplineSpec)));
    lines.push(attempt("reconfigure", () => cubicSpline({ name: "main", op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0, 1], points: [0.5, 1.5, 2.5] })));
    lines.push(attempt("query-before-configure", () => cubicSpline({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-xs", () => cubicSpline({ name: "other", op: "configure", xs: [0, 1, 1, 3], ys: [0, 1, 0, 1], points: [0.5] } as unknown as CubicSplineSpec)));
    lines.push(attempt("bad-ys", () => cubicSpline({ name: "other", op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0], points: [0.5] } as unknown as CubicSplineSpec)));
    lines.push(attempt("bad-probe", () => cubicSpline({ name: "main", op: "query", probe: 0 } as unknown as CubicSplineSpec)));
    lines.push(attempt("xs-on-query", () => cubicSpline({ name: "main", op: "query", xs: [0, 1, 2, 3], probe: 1 } as unknown as CubicSplineSpec)));
    lines.push(attempt("secret-name", () => cubicSpline({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cubicSpline({ name: "main", op: "status", password: "x" } as unknown as CubicSplineSpec)));
    lines.push(attempt("unknown-field", () => cubicSpline({ name: "main", op: "status", retries: 3 } as unknown as CubicSplineSpec)));
    lines.push(`clean ${describe(cubicSpline({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cubicSpline({ name: "main", op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0, 1], points: [0.5, 1.5, 2.5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CubicSplineSpec, CubicSplineResult>("cubicSpline", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CubicSplineSpec, CubicSplineResult>("cubicSpline", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-points", () =>
      trap<CubicSplineSpec, CubicSplineResult>("cubicSpline", { name: "other", op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0, 1], points: [4] })));
    lines.push(`clean ${describe(cubicSpline({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cubicSpline({ name: "main", op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0, 1], points: [0.5, 1.5, 2.5] })));
    const g = gate({ question: "finish cubic-spline?" });
    const status = cubicSpline({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
