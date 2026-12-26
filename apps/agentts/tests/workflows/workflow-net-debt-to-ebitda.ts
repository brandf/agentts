// net-debt-to-ebitda trap test workflow (sequence 2026-12-25ak slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  netDebtToEbitda,
  type NetDebtToEbitdaResult,
  type NetDebtToEbitdaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NetDebtToEbitdaInput { mode: string; label: string }
export interface NetDebtToEbitdaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NetDebtToEbitdaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NetDebtToEbitdaInput,
): NetDebtToEbitdaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(netDebtToEbitda({ name: "main", op: "configure", netdebtfigures: [600, 200, 100] })));
    lines.push(describe(netDebtToEbitda({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(netDebtToEbitda({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(netDebtToEbitda({ name: "main", op: "configure", netdebtfigures: [600, 200, 100] })));
    lines.push(attempt("bad-op", () => netDebtToEbitda({ name: "main", op: "peek" } as unknown as NetDebtToEbitdaSpec)));
    lines.push(attempt("reconfigure", () => netDebtToEbitda({ name: "main", op: "configure", netdebtfigures: [600, 200, 100] })));
    lines.push(attempt("query-before-configure", () => netDebtToEbitda({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-netdebtfigures", () => netDebtToEbitda({ name: "other", op: "configure", netdebtfigures: [] } as unknown as NetDebtToEbitdaSpec)));
    lines.push(attempt("bad-probe", () => netDebtToEbitda({ name: "main", op: "query", probe: 0 } as unknown as NetDebtToEbitdaSpec)));
    lines.push(attempt("netdebtfigures-on-query", () => netDebtToEbitda({ name: "main", op: "query", netdebtfigures: [600, 200, 100], probe: 1 } as unknown as NetDebtToEbitdaSpec)));
    lines.push(attempt("secret-name", () => netDebtToEbitda({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => netDebtToEbitda({ name: "main", op: "status", password: "x" } as unknown as NetDebtToEbitdaSpec)));
    lines.push(attempt("unknown-field", () => netDebtToEbitda({ name: "main", op: "status", retries: 3 } as unknown as NetDebtToEbitdaSpec)));
    lines.push(`clean ${describe(netDebtToEbitda({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(netDebtToEbitda({ name: "main", op: "configure", netdebtfigures: [600, 200, 100] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NetDebtToEbitdaSpec, NetDebtToEbitdaResult>("netDebtToEbitda", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NetDebtToEbitdaSpec, NetDebtToEbitdaResult>("netDebtToEbitda", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-netdebtfigures", () =>
      trap<NetDebtToEbitdaSpec, NetDebtToEbitdaResult>("netDebtToEbitda", { name: "other", op: "configure", netdebtfigures: [] })));
    lines.push(`clean ${describe(netDebtToEbitda({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(netDebtToEbitda({ name: "main", op: "configure", netdebtfigures: [600, 200, 100] })));
    const g = gate({ question: "finish net-debt-to-ebitda?" });
    const status = netDebtToEbitda({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
