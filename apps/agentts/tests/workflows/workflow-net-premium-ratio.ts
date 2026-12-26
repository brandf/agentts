// net-premium-ratio trap test workflow (sequence 2026-12-25at slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  netPremiumRatio,
  type NetPremiumRatioResult,
  type NetPremiumRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NetPremiumRatioInput { mode: string; label: string }
export interface NetPremiumRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NetPremiumRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NetPremiumRatioInput,
): NetPremiumRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(netPremiumRatio({ name: "main", op: "configure", netpremiumfigures: [750, 1000, 600] })));
    lines.push(describe(netPremiumRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(netPremiumRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(netPremiumRatio({ name: "main", op: "configure", netpremiumfigures: [750, 1000, 600] })));
    lines.push(attempt("bad-op", () => netPremiumRatio({ name: "main", op: "peek" } as unknown as NetPremiumRatioSpec)));
    lines.push(attempt("reconfigure", () => netPremiumRatio({ name: "main", op: "configure", netpremiumfigures: [750, 1000, 600] })));
    lines.push(attempt("query-before-configure", () => netPremiumRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-netpremiumfigures", () => netPremiumRatio({ name: "other", op: "configure", netpremiumfigures: [] } as unknown as NetPremiumRatioSpec)));
    lines.push(attempt("bad-probe", () => netPremiumRatio({ name: "main", op: "query", probe: 0 } as unknown as NetPremiumRatioSpec)));
    lines.push(attempt("netpremiumfigures-on-query", () => netPremiumRatio({ name: "main", op: "query", netpremiumfigures: [750, 1000, 600], probe: 1 } as unknown as NetPremiumRatioSpec)));
    lines.push(attempt("secret-name", () => netPremiumRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => netPremiumRatio({ name: "main", op: "status", password: "x" } as unknown as NetPremiumRatioSpec)));
    lines.push(attempt("unknown-field", () => netPremiumRatio({ name: "main", op: "status", retries: 3 } as unknown as NetPremiumRatioSpec)));
    lines.push(`clean ${describe(netPremiumRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(netPremiumRatio({ name: "main", op: "configure", netpremiumfigures: [750, 1000, 600] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NetPremiumRatioSpec, NetPremiumRatioResult>("netPremiumRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NetPremiumRatioSpec, NetPremiumRatioResult>("netPremiumRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-netpremiumfigures", () =>
      trap<NetPremiumRatioSpec, NetPremiumRatioResult>("netPremiumRatio", { name: "other", op: "configure", netpremiumfigures: [] })));
    lines.push(`clean ${describe(netPremiumRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(netPremiumRatio({ name: "main", op: "configure", netpremiumfigures: [750, 1000, 600] })));
    const g = gate({ question: "finish net-premium-ratio?" });
    const status = netPremiumRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
