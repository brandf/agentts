// peg-ratio trap test workflow (sequence 2026-12-29 slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pegRatio,
  type PegRatioResult,
  type PegRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PegRatioInput { mode: string; label: string }
export interface PegRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PegRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PegRatioInput,
): PegRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pegRatio({ name: "main", op: "configure", pegfigures: [60, 2, 20] })));
    lines.push(describe(pegRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(pegRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pegRatio({ name: "main", op: "configure", pegfigures: [60, 2, 20] })));
    lines.push(attempt("bad-op", () => pegRatio({ name: "main", op: "peek" } as unknown as PegRatioSpec)));
    lines.push(attempt("reconfigure", () => pegRatio({ name: "main", op: "configure", pegfigures: [60, 2, 20] })));
    lines.push(attempt("query-before-configure", () => pegRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pegfigures", () => pegRatio({ name: "other", op: "configure", pegfigures: [] } as unknown as PegRatioSpec)));
    lines.push(attempt("bad-probe", () => pegRatio({ name: "main", op: "query", probe: 0 } as unknown as PegRatioSpec)));
    lines.push(attempt("pegfigures-on-query", () => pegRatio({ name: "main", op: "query", pegfigures: [60, 2, 20], probe: 1 } as unknown as PegRatioSpec)));
    lines.push(attempt("secret-name", () => pegRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pegRatio({ name: "main", op: "status", password: "x" } as unknown as PegRatioSpec)));
    lines.push(attempt("unknown-field", () => pegRatio({ name: "main", op: "status", retries: 3 } as unknown as PegRatioSpec)));
    lines.push(`clean ${describe(pegRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pegRatio({ name: "main", op: "configure", pegfigures: [60, 2, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PegRatioSpec, PegRatioResult>("pegRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PegRatioSpec, PegRatioResult>("pegRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-pegfigures", () =>
      trap<PegRatioSpec, PegRatioResult>("pegRatio", { name: "other", op: "configure", pegfigures: [] })));
    lines.push(`clean ${describe(pegRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pegRatio({ name: "main", op: "configure", pegfigures: [60, 2, 20] })));
    const g = gate({ question: "finish peg-ratio?" });
    const status = pegRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
