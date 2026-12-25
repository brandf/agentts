// cusum-changepoint trap test workflow (PM
// 2026-12-24m slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cusumChangepoint,
  type CusumChangepointResult,
  type CusumChangepointSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CusumChangepointInput { mode: string; label: string }
export interface CusumChangepointOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CusumChangepointResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CusumChangepointInput,
): CusumChangepointOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cusumChangepoint({ name: "main", op: "configure", series: [0, 0, 0, 2, 2, 2, 2], target: 0, drift: 0.5, threshold: 3 })));
    lines.push(describe(cusumChangepoint({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cusumChangepoint({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cusumChangepoint({ name: "main", op: "configure", series: [0, 0, 0, 2, 2, 2, 2], target: 0, drift: 0.5, threshold: 3 })));
    lines.push(attempt("bad-op", () => cusumChangepoint({ name: "main", op: "peek" } as unknown as CusumChangepointSpec)));
    lines.push(attempt("reconfigure", () => cusumChangepoint({ name: "main", op: "configure", series: [0, 0, 0, 2, 2, 2, 2], target: 0, drift: 0.5, threshold: 3 })));
    lines.push(attempt("query-before-configure", () => cusumChangepoint({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-series", () => cusumChangepoint({ name: "other", op: "configure", series: [0, "x"], target: 0, drift: 0.5, threshold: 3 } as unknown as CusumChangepointSpec)));
    lines.push(attempt("bad-target", () => cusumChangepoint({ name: "other", op: "configure", series: [0, 2], target: "0", drift: 0.5, threshold: 3 } as unknown as CusumChangepointSpec)));
    lines.push(attempt("bad-probe", () => cusumChangepoint({ name: "main", op: "query", probe: 0 } as unknown as CusumChangepointSpec)));
    lines.push(attempt("series-on-query", () => cusumChangepoint({ name: "main", op: "query", series: [0, 0, 0, 2, 2, 2, 2], probe: 1 } as unknown as CusumChangepointSpec)));
    lines.push(attempt("secret-name", () => cusumChangepoint({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cusumChangepoint({ name: "main", op: "status", password: "x" } as unknown as CusumChangepointSpec)));
    lines.push(attempt("unknown-field", () => cusumChangepoint({ name: "main", op: "status", retries: 3 } as unknown as CusumChangepointSpec)));
    lines.push(`clean ${describe(cusumChangepoint({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cusumChangepoint({ name: "main", op: "configure", series: [0, 0, 0, 2, 2, 2, 2], target: 0, drift: 0.5, threshold: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CusumChangepointSpec, CusumChangepointResult>("cusumChangepoint", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CusumChangepointSpec, CusumChangepointResult>("cusumChangepoint", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-threshold", () =>
      trap<CusumChangepointSpec, CusumChangepointResult>("cusumChangepoint", { name: "other", op: "configure", series: [0, 2], target: 0, drift: 0.5, threshold: 0 })));
    lines.push(`clean ${describe(cusumChangepoint({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cusumChangepoint({ name: "main", op: "configure", series: [0, 0, 0, 2, 2, 2, 2], target: 0, drift: 0.5, threshold: 3 })));
    const g = gate({ question: "finish cusum-changepoint?" });
    const status = cusumChangepoint({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
