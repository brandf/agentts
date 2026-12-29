// sharpe-lpm-ratio trap test workflow (sequence 2026-12-29d slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sharpeLpmRatio,
  type SharpeLpmRatioResult,
  type SharpeLpmRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SharpeLpmRatioInput { mode: string; label: string }
export interface SharpeLpmRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SharpeLpmRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SharpeLpmRatioInput,
): SharpeLpmRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sharpeLpmRatio({ name: "main", op: "configure", sharpelpmfigures: [0.12, 0.0036] })));
    lines.push(describe(sharpeLpmRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sharpeLpmRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sharpeLpmRatio({ name: "main", op: "configure", sharpelpmfigures: [0.12, 0.0036] })));
    lines.push(attempt("bad-op", () => sharpeLpmRatio({ name: "main", op: "peek" } as unknown as SharpeLpmRatioSpec)));
    lines.push(attempt("reconfigure", () => sharpeLpmRatio({ name: "main", op: "configure", sharpelpmfigures: [0.12, 0.0036] })));
    lines.push(attempt("query-before-configure", () => sharpeLpmRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sharpelpmfigures", () => sharpeLpmRatio({ name: "other", op: "configure", sharpelpmfigures: [] } as unknown as SharpeLpmRatioSpec)));
    lines.push(attempt("bad-probe", () => sharpeLpmRatio({ name: "main", op: "query", probe: 0 } as unknown as SharpeLpmRatioSpec)));
    lines.push(attempt("sharpelpmfigures-on-query", () => sharpeLpmRatio({ name: "main", op: "query", sharpelpmfigures: [0.12, 0.0036], probe: 1 } as unknown as SharpeLpmRatioSpec)));
    lines.push(attempt("secret-name", () => sharpeLpmRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sharpeLpmRatio({ name: "main", op: "status", password: "x" } as unknown as SharpeLpmRatioSpec)));
    lines.push(attempt("unknown-field", () => sharpeLpmRatio({ name: "main", op: "status", retries: 3 } as unknown as SharpeLpmRatioSpec)));
    lines.push(`clean ${describe(sharpeLpmRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sharpeLpmRatio({ name: "main", op: "configure", sharpelpmfigures: [0.12, 0.0036] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SharpeLpmRatioSpec, SharpeLpmRatioResult>("sharpeLpmRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SharpeLpmRatioSpec, SharpeLpmRatioResult>("sharpeLpmRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sharpelpmfigures", () =>
      trap<SharpeLpmRatioSpec, SharpeLpmRatioResult>("sharpeLpmRatio", { name: "other", op: "configure", sharpelpmfigures: [] })));
    lines.push(`clean ${describe(sharpeLpmRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sharpeLpmRatio({ name: "main", op: "configure", sharpelpmfigures: [0.12, 0.0036] })));
    const g = gate({ question: "finish sharpe-lpm-ratio?" });
    const status = sharpeLpmRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
