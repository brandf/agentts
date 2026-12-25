// peto-odds-ratio trap test workflow (PM 2026-12-25h slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  petoOddsRatio,
  type PetoOddsRatioResult,
  type PetoOddsRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PetoOddsRatioInput { mode: string; label: string }
export interface PetoOddsRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PetoOddsRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PetoOddsRatioInput,
): PetoOddsRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(petoOddsRatio({ name: "main", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] })));
    lines.push(describe(petoOddsRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(petoOddsRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(petoOddsRatio({ name: "main", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] })));
    lines.push(attempt("bad-op", () => petoOddsRatio({ name: "main", op: "peek" } as unknown as PetoOddsRatioSpec)));
    lines.push(attempt("reconfigure", () => petoOddsRatio({ name: "main", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] })));
    lines.push(attempt("query-before-configure", () => petoOddsRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-a", () => petoOddsRatio({ name: "other", op: "configure", a: [8], b: [2, 8], c: [4, 6], d: [6, 14] } as unknown as PetoOddsRatioSpec)));
    lines.push(attempt("bad-b", () => petoOddsRatio({ name: "other", op: "configure", a: [8, 12], b: [2], c: [4, 6], d: [6, 14] } as unknown as PetoOddsRatioSpec)));
    lines.push(attempt("bad-c", () => petoOddsRatio({ name: "other", op: "configure", a: [8, 12], b: [2, 8], c: [4], d: [6, 14] } as unknown as PetoOddsRatioSpec)));
    lines.push(attempt("bad-d", () => petoOddsRatio({ name: "other", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6] } as unknown as PetoOddsRatioSpec)));
    lines.push(attempt("bad-probe", () => petoOddsRatio({ name: "main", op: "query", probe: 0 } as unknown as PetoOddsRatioSpec)));
    lines.push(attempt("a-on-query", () => petoOddsRatio({ name: "main", op: "query", a: [8, 12], probe: 1 } as unknown as PetoOddsRatioSpec)));
    lines.push(attempt("secret-name", () => petoOddsRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => petoOddsRatio({ name: "main", op: "status", password: "x" } as unknown as PetoOddsRatioSpec)));
    lines.push(attempt("unknown-field", () => petoOddsRatio({ name: "main", op: "status", retries: 3 } as unknown as PetoOddsRatioSpec)));
    lines.push(`clean ${describe(petoOddsRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(petoOddsRatio({ name: "main", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PetoOddsRatioSpec, PetoOddsRatioResult>("petoOddsRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PetoOddsRatioSpec, PetoOddsRatioResult>("petoOddsRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-d", () =>
      trap<PetoOddsRatioSpec, PetoOddsRatioResult>("petoOddsRatio", { name: "other", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6] })));
    lines.push(`clean ${describe(petoOddsRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(petoOddsRatio({ name: "main", op: "configure", a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] })));
    const g = gate({ question: "finish peto-odds-ratio?" });
    const status = petoOddsRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
