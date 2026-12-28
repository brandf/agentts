// tabulability-ratio trap test workflow (sequence 2026-12-25cs slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tabulabilityRatio,
  type TabulabilityRatioResult,
  type TabulabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TabulabilityRatioInput { mode: string; label: string }
export interface TabulabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TabulabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TabulabilityRatioInput,
): TabulabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tabulabilityRatio({ name: "main", op: "configure", tabulabilityfigures: [890, 1000, 610] })));
    lines.push(describe(tabulabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(tabulabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tabulabilityRatio({ name: "main", op: "configure", tabulabilityfigures: [890, 1000, 610] })));
    lines.push(attempt("bad-op", () => tabulabilityRatio({ name: "main", op: "peek" } as unknown as TabulabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => tabulabilityRatio({ name: "main", op: "configure", tabulabilityfigures: [890, 1000, 610] })));
    lines.push(attempt("query-before-configure", () => tabulabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-tabulabilityfigures", () => tabulabilityRatio({ name: "other", op: "configure", tabulabilityfigures: [] } as unknown as TabulabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => tabulabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as TabulabilityRatioSpec)));
    lines.push(attempt("tabulabilityfigures-on-query", () => tabulabilityRatio({ name: "main", op: "query", tabulabilityfigures: [890, 1000, 610], probe: 1 } as unknown as TabulabilityRatioSpec)));
    lines.push(attempt("secret-name", () => tabulabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tabulabilityRatio({ name: "main", op: "status", password: "x" } as unknown as TabulabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => tabulabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as TabulabilityRatioSpec)));
    lines.push(`clean ${describe(tabulabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tabulabilityRatio({ name: "main", op: "configure", tabulabilityfigures: [890, 1000, 610] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TabulabilityRatioSpec, TabulabilityRatioResult>("tabulabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TabulabilityRatioSpec, TabulabilityRatioResult>("tabulabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-tabulabilityfigures", () =>
      trap<TabulabilityRatioSpec, TabulabilityRatioResult>("tabulabilityRatio", { name: "other", op: "configure", tabulabilityfigures: [] })));
    lines.push(`clean ${describe(tabulabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tabulabilityRatio({ name: "main", op: "configure", tabulabilityfigures: [890, 1000, 610] })));
    const g = gate({ question: "finish tabulability-ratio?" });
    const status = tabulabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
