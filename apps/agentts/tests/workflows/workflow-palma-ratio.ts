// palma-ratio trap test workflow (PM 2026-12-25o slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  palmaRatio,
  type PalmaRatioResult,
  type PalmaRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PalmaRatioInput { mode: string; label: string }
export interface PalmaRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PalmaRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PalmaRatioInput,
): PalmaRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(palmaRatio({ name: "main", op: "configure", incomes: [5, 8, 10, 12, 15, 18, 22, 28, 40, 92] })));
    lines.push(describe(palmaRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(palmaRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(palmaRatio({ name: "main", op: "configure", incomes: [5, 8, 10, 12, 15, 18, 22, 28, 40, 92] })));
    lines.push(attempt("bad-op", () => palmaRatio({ name: "main", op: "peek" } as unknown as PalmaRatioSpec)));
    lines.push(attempt("reconfigure", () => palmaRatio({ name: "main", op: "configure", incomes: [5, 8, 10, 12, 15, 18, 22, 28, 40, 92] })));
    lines.push(attempt("query-before-configure", () => palmaRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-incomes", () => palmaRatio({ name: "other", op: "configure", incomes: [] } as unknown as PalmaRatioSpec)));
    lines.push(attempt("bad-probe", () => palmaRatio({ name: "main", op: "query", probe: 0 } as unknown as PalmaRatioSpec)));
    lines.push(attempt("incomes-on-query", () => palmaRatio({ name: "main", op: "query", incomes: [5, 8, 10, 12, 15, 18, 22, 28, 40, 92], probe: 1 } as unknown as PalmaRatioSpec)));
    lines.push(attempt("secret-name", () => palmaRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => palmaRatio({ name: "main", op: "status", password: "x" } as unknown as PalmaRatioSpec)));
    lines.push(attempt("unknown-field", () => palmaRatio({ name: "main", op: "status", retries: 3 } as unknown as PalmaRatioSpec)));
    lines.push(`clean ${describe(palmaRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(palmaRatio({ name: "main", op: "configure", incomes: [5, 8, 10, 12, 15, 18, 22, 28, 40, 92] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PalmaRatioSpec, PalmaRatioResult>("palmaRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PalmaRatioSpec, PalmaRatioResult>("palmaRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-incomes", () =>
      trap<PalmaRatioSpec, PalmaRatioResult>("palmaRatio", { name: "other", op: "configure", incomes: [] })));
    lines.push(`clean ${describe(palmaRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(palmaRatio({ name: "main", op: "configure", incomes: [5, 8, 10, 12, 15, 18, 22, 28, 40, 92] })));
    const g = gate({ question: "finish palma-ratio?" });
    const status = palmaRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
