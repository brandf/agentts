// dffits trap test workflow (PM 2026-12-25c slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dffits,
  type DffitsResult,
  type DffitsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DffitsInput { mode: string; label: string }
export interface DffitsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DffitsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DffitsInput,
): DffitsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dffits({ name: "main", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 })));
    lines.push(describe(dffits({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(dffits({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dffits({ name: "main", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 })));
    lines.push(attempt("bad-op", () => dffits({ name: "main", op: "peek" } as unknown as DffitsSpec)));
    lines.push(attempt("reconfigure", () => dffits({ name: "main", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 })));
    lines.push(attempt("query-before-configure", () => dffits({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-residuals", () => dffits({ name: "other", op: "configure", residuals: [1, -2], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 } as unknown as DffitsSpec)));
    lines.push(attempt("bad-leverages", () => dffits({ name: "other", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2], parameters: 2, mse: 8 } as unknown as DffitsSpec)));
    lines.push(attempt("bad-parameters", () => dffits({ name: "other", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 0, mse: 8 } as unknown as DffitsSpec)));
    lines.push(attempt("bad-mse", () => dffits({ name: "other", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 0 } as unknown as DffitsSpec)));
    lines.push(attempt("bad-probe", () => dffits({ name: "main", op: "query", probe: 0 } as unknown as DffitsSpec)));
    lines.push(attempt("residuals-on-query", () => dffits({ name: "main", op: "query", residuals: [1, -2, 3, 0.5, -1], probe: 1 } as unknown as DffitsSpec)));
    lines.push(attempt("secret-name", () => dffits({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dffits({ name: "main", op: "status", password: "x" } as unknown as DffitsSpec)));
    lines.push(attempt("unknown-field", () => dffits({ name: "main", op: "status", retries: 3 } as unknown as DffitsSpec)));
    lines.push(`clean ${describe(dffits({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dffits({ name: "main", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 })));
    lines.push(attempt("direct-garbage", () =>
      trap<DffitsSpec, DffitsResult>("dffits", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DffitsSpec, DffitsResult>("dffits", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-mse", () =>
      trap<DffitsSpec, DffitsResult>("dffits", { name: "other", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 0 })));
    lines.push(`clean ${describe(dffits({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dffits({ name: "main", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 })));
    const g = gate({ question: "finish dffits?" });
    const status = dffits({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
