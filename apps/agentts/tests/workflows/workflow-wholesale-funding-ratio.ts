// wholesale-funding-ratio trap test workflow (sequence 2026-12-25an slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  wholesaleFundingRatio,
  type WholesaleFundingRatioResult,
  type WholesaleFundingRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WholesaleFundingRatioInput { mode: string; label: string }
export interface WholesaleFundingRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WholesaleFundingRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WholesaleFundingRatioInput,
): WholesaleFundingRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(wholesaleFundingRatio({ name: "main", op: "configure", wfrfigures: [300, 1000, 700] })));
    lines.push(describe(wholesaleFundingRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(wholesaleFundingRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(wholesaleFundingRatio({ name: "main", op: "configure", wfrfigures: [300, 1000, 700] })));
    lines.push(attempt("bad-op", () => wholesaleFundingRatio({ name: "main", op: "peek" } as unknown as WholesaleFundingRatioSpec)));
    lines.push(attempt("reconfigure", () => wholesaleFundingRatio({ name: "main", op: "configure", wfrfigures: [300, 1000, 700] })));
    lines.push(attempt("query-before-configure", () => wholesaleFundingRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-wfrfigures", () => wholesaleFundingRatio({ name: "other", op: "configure", wfrfigures: [] } as unknown as WholesaleFundingRatioSpec)));
    lines.push(attempt("bad-probe", () => wholesaleFundingRatio({ name: "main", op: "query", probe: 0 } as unknown as WholesaleFundingRatioSpec)));
    lines.push(attempt("wfrfigures-on-query", () => wholesaleFundingRatio({ name: "main", op: "query", wfrfigures: [300, 1000, 700], probe: 1 } as unknown as WholesaleFundingRatioSpec)));
    lines.push(attempt("secret-name", () => wholesaleFundingRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => wholesaleFundingRatio({ name: "main", op: "status", password: "x" } as unknown as WholesaleFundingRatioSpec)));
    lines.push(attempt("unknown-field", () => wholesaleFundingRatio({ name: "main", op: "status", retries: 3 } as unknown as WholesaleFundingRatioSpec)));
    lines.push(`clean ${describe(wholesaleFundingRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(wholesaleFundingRatio({ name: "main", op: "configure", wfrfigures: [300, 1000, 700] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WholesaleFundingRatioSpec, WholesaleFundingRatioResult>("wholesaleFundingRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WholesaleFundingRatioSpec, WholesaleFundingRatioResult>("wholesaleFundingRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-wfrfigures", () =>
      trap<WholesaleFundingRatioSpec, WholesaleFundingRatioResult>("wholesaleFundingRatio", { name: "other", op: "configure", wfrfigures: [] })));
    lines.push(`clean ${describe(wholesaleFundingRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(wholesaleFundingRatio({ name: "main", op: "configure", wfrfigures: [300, 1000, 700] })));
    const g = gate({ question: "finish wholesale-funding-ratio?" });
    const status = wholesaleFundingRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
