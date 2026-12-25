// box-pierce trap test workflow (PM 2026-12-24x slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  boxPierce,
  type BoxPierceResult,
  type BoxPierceSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BoxPierceInput { mode: string; label: string }
export interface BoxPierceOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BoxPierceResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BoxPierceInput,
): BoxPierceOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(boxPierce({ name: "main", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11, 10, 12], lags: 3, alpha: 0.05 })));
    lines.push(describe(boxPierce({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(boxPierce({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(boxPierce({ name: "main", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11, 10, 12], lags: 3, alpha: 0.05 })));
    lines.push(attempt("bad-op", () => boxPierce({ name: "main", op: "peek" } as unknown as BoxPierceSpec)));
    lines.push(attempt("reconfigure", () => boxPierce({ name: "main", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11, 10, 12], lags: 3, alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => boxPierce({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-values", () => boxPierce({ name: "other", op: "configure", values: [1, 2], lags: 3, alpha: 0.05 } as unknown as BoxPierceSpec)));
    lines.push(attempt("bad-lags", () => boxPierce({ name: "other", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11, 10, 12], lags: 0, alpha: 0.05 } as unknown as BoxPierceSpec)));
    lines.push(attempt("bad-alpha", () => boxPierce({ name: "other", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11, 10, 12], lags: 3, alpha: 2 } as unknown as BoxPierceSpec)));
    lines.push(attempt("bad-probe", () => boxPierce({ name: "main", op: "query", probe: 0 } as unknown as BoxPierceSpec)));
    lines.push(attempt("values-on-query", () => boxPierce({ name: "main", op: "query", values: [3, 5, 4, 6, 8, 7, 9, 11, 10, 12], probe: 1 } as unknown as BoxPierceSpec)));
    lines.push(attempt("secret-name", () => boxPierce({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => boxPierce({ name: "main", op: "status", password: "x" } as unknown as BoxPierceSpec)));
    lines.push(attempt("unknown-field", () => boxPierce({ name: "main", op: "status", retries: 3 } as unknown as BoxPierceSpec)));
    lines.push(`clean ${describe(boxPierce({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(boxPierce({ name: "main", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11, 10, 12], lags: 3, alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BoxPierceSpec, BoxPierceResult>("boxPierce", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BoxPierceSpec, BoxPierceResult>("boxPierce", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<BoxPierceSpec, BoxPierceResult>("boxPierce", { name: "other", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11, 10, 12], lags: 3, alpha: 2 })));
    lines.push(`clean ${describe(boxPierce({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(boxPierce({ name: "main", op: "configure", values: [3, 5, 4, 6, 8, 7, 9, 11, 10, 12], lags: 3, alpha: 0.05 })));
    const g = gate({ question: "finish box-pierce?" });
    const status = boxPierce({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
