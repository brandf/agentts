// net-stable-funding-ratio trap test workflow (sequence 2026-12-25am slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  netStableFundingRatio,
  type NetStableFundingRatioResult,
  type NetStableFundingRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NetStableFundingRatioInput { mode: string; label: string }
export interface NetStableFundingRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NetStableFundingRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NetStableFundingRatioInput,
): NetStableFundingRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(netStableFundingRatio({ name: "main", op: "configure", nsfrfigures: [1100, 1000, 200] })));
    lines.push(describe(netStableFundingRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(netStableFundingRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(netStableFundingRatio({ name: "main", op: "configure", nsfrfigures: [1100, 1000, 200] })));
    lines.push(attempt("bad-op", () => netStableFundingRatio({ name: "main", op: "peek" } as unknown as NetStableFundingRatioSpec)));
    lines.push(attempt("reconfigure", () => netStableFundingRatio({ name: "main", op: "configure", nsfrfigures: [1100, 1000, 200] })));
    lines.push(attempt("query-before-configure", () => netStableFundingRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-nsfrfigures", () => netStableFundingRatio({ name: "other", op: "configure", nsfrfigures: [] } as unknown as NetStableFundingRatioSpec)));
    lines.push(attempt("bad-probe", () => netStableFundingRatio({ name: "main", op: "query", probe: 0 } as unknown as NetStableFundingRatioSpec)));
    lines.push(attempt("nsfrfigures-on-query", () => netStableFundingRatio({ name: "main", op: "query", nsfrfigures: [1100, 1000, 200], probe: 1 } as unknown as NetStableFundingRatioSpec)));
    lines.push(attempt("secret-name", () => netStableFundingRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => netStableFundingRatio({ name: "main", op: "status", password: "x" } as unknown as NetStableFundingRatioSpec)));
    lines.push(attempt("unknown-field", () => netStableFundingRatio({ name: "main", op: "status", retries: 3 } as unknown as NetStableFundingRatioSpec)));
    lines.push(`clean ${describe(netStableFundingRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(netStableFundingRatio({ name: "main", op: "configure", nsfrfigures: [1100, 1000, 200] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NetStableFundingRatioSpec, NetStableFundingRatioResult>("netStableFundingRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NetStableFundingRatioSpec, NetStableFundingRatioResult>("netStableFundingRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-nsfrfigures", () =>
      trap<NetStableFundingRatioSpec, NetStableFundingRatioResult>("netStableFundingRatio", { name: "other", op: "configure", nsfrfigures: [] })));
    lines.push(`clean ${describe(netStableFundingRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(netStableFundingRatio({ name: "main", op: "configure", nsfrfigures: [1100, 1000, 200] })));
    const g = gate({ question: "finish net-stable-funding-ratio?" });
    const status = netStableFundingRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
