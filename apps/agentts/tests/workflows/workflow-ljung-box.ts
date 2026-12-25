// ljung-box trap test workflow (PM 2026-12-24w slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  ljungBox,
  type LjungBoxResult,
  type LjungBoxSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LjungBoxInput { mode: string; label: string }
export interface LjungBoxOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LjungBoxResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LjungBoxInput,
): LjungBoxOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ljungBox({ name: "main", op: "configure", values: [1, 3, 2, 5, 4, 7, 6, 9, 8, 11], lags: 3, alpha: 0.05 })));
    lines.push(describe(ljungBox({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(ljungBox({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ljungBox({ name: "main", op: "configure", values: [1, 3, 2, 5, 4, 7, 6, 9, 8, 11], lags: 3, alpha: 0.05 })));
    lines.push(attempt("bad-op", () => ljungBox({ name: "main", op: "peek" } as unknown as LjungBoxSpec)));
    lines.push(attempt("reconfigure", () => ljungBox({ name: "main", op: "configure", values: [1, 3, 2, 5, 4, 7, 6, 9, 8, 11], lags: 3, alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => ljungBox({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-values", () => ljungBox({ name: "other", op: "configure", values: [1, 3, 2, 5], lags: 3, alpha: 0.05 } as unknown as LjungBoxSpec)));
    lines.push(attempt("bad-lags", () => ljungBox({ name: "other", op: "configure", values: [1, 3, 2, 5, 4, 7, 6, 9, 8, 11], lags: 0, alpha: 0.05 } as unknown as LjungBoxSpec)));
    lines.push(attempt("bad-alpha", () => ljungBox({ name: "other", op: "configure", values: [1, 3, 2, 5, 4, 7, 6, 9, 8, 11], lags: 3, alpha: 0 } as unknown as LjungBoxSpec)));
    lines.push(attempt("bad-probe", () => ljungBox({ name: "main", op: "query", probe: 0 } as unknown as LjungBoxSpec)));
    lines.push(attempt("values-on-query", () => ljungBox({ name: "main", op: "query", values: [1, 3, 2, 5, 4, 7, 6, 9, 8, 11], probe: 1 } as unknown as LjungBoxSpec)));
    lines.push(attempt("secret-name", () => ljungBox({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ljungBox({ name: "main", op: "status", password: "x" } as unknown as LjungBoxSpec)));
    lines.push(attempt("unknown-field", () => ljungBox({ name: "main", op: "status", retries: 3 } as unknown as LjungBoxSpec)));
    lines.push(`clean ${describe(ljungBox({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ljungBox({ name: "main", op: "configure", values: [1, 3, 2, 5, 4, 7, 6, 9, 8, 11], lags: 3, alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<LjungBoxSpec, LjungBoxResult>("ljungBox", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LjungBoxSpec, LjungBoxResult>("ljungBox", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<LjungBoxSpec, LjungBoxResult>("ljungBox", { name: "other", op: "configure", values: [1, 3, 2, 5, 4, 7, 6, 9, 8, 11], lags: 3, alpha: 0 })));
    lines.push(`clean ${describe(ljungBox({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ljungBox({ name: "main", op: "configure", values: [1, 3, 2, 5, 4, 7, 6, 9, 8, 11], lags: 3, alpha: 0.05 })));
    const g = gate({ question: "finish ljung-box?" });
    const status = ljungBox({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
