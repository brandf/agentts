// cooks-distance trap test workflow (PM 2026-12-25a slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cooksDistance,
  type CooksDistanceResult,
  type CooksDistanceSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CooksDistanceInput { mode: string; label: string }
export interface CooksDistanceOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CooksDistanceResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CooksDistanceInput,
): CooksDistanceOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cooksDistance({ name: "main", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5], parameters: 2, mse: 4 })));
    lines.push(describe(cooksDistance({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cooksDistance({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cooksDistance({ name: "main", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5], parameters: 2, mse: 4 })));
    lines.push(attempt("bad-op", () => cooksDistance({ name: "main", op: "peek" } as unknown as CooksDistanceSpec)));
    lines.push(attempt("reconfigure", () => cooksDistance({ name: "main", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5], parameters: 2, mse: 4 })));
    lines.push(attempt("query-before-configure", () => cooksDistance({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-residuals", () => cooksDistance({ name: "other", op: "configure", residuals: [1, -2], leverages: [0.1, 0.2, 0.5], parameters: 2, mse: 4 } as unknown as CooksDistanceSpec)));
    lines.push(attempt("bad-leverages", () => cooksDistance({ name: "other", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2], parameters: 2, mse: 4 } as unknown as CooksDistanceSpec)));
    lines.push(attempt("bad-parameters", () => cooksDistance({ name: "other", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5], parameters: 0, mse: 4 } as unknown as CooksDistanceSpec)));
    lines.push(attempt("bad-mse", () => cooksDistance({ name: "other", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5], parameters: 2, mse: 0 } as unknown as CooksDistanceSpec)));
    lines.push(attempt("bad-probe", () => cooksDistance({ name: "main", op: "query", probe: 0 } as unknown as CooksDistanceSpec)));
    lines.push(attempt("residuals-on-query", () => cooksDistance({ name: "main", op: "query", residuals: [1, -2, 3], probe: 1 } as unknown as CooksDistanceSpec)));
    lines.push(attempt("secret-name", () => cooksDistance({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cooksDistance({ name: "main", op: "status", password: "x" } as unknown as CooksDistanceSpec)));
    lines.push(attempt("unknown-field", () => cooksDistance({ name: "main", op: "status", retries: 3 } as unknown as CooksDistanceSpec)));
    lines.push(`clean ${describe(cooksDistance({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cooksDistance({ name: "main", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5], parameters: 2, mse: 4 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CooksDistanceSpec, CooksDistanceResult>("cooksDistance", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CooksDistanceSpec, CooksDistanceResult>("cooksDistance", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-mse", () =>
      trap<CooksDistanceSpec, CooksDistanceResult>("cooksDistance", { name: "other", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5], parameters: 2, mse: 0 })));
    lines.push(`clean ${describe(cooksDistance({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cooksDistance({ name: "main", op: "configure", residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5], parameters: 2, mse: 4 })));
    const g = gate({ question: "finish cooks-distance?" });
    const status = cooksDistance({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
