// net-interest-margin trap test workflow (sequence 2026-12-25al slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  netInterestMargin,
  type NetInterestMarginResult,
  type NetInterestMarginSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NetInterestMarginInput { mode: string; label: string }
export interface NetInterestMarginOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NetInterestMarginResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NetInterestMarginInput,
): NetInterestMarginOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(netInterestMargin({ name: "main", op: "configure", nimfigures: [50, 1000, 20] })));
    lines.push(describe(netInterestMargin({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(netInterestMargin({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(netInterestMargin({ name: "main", op: "configure", nimfigures: [50, 1000, 20] })));
    lines.push(attempt("bad-op", () => netInterestMargin({ name: "main", op: "peek" } as unknown as NetInterestMarginSpec)));
    lines.push(attempt("reconfigure", () => netInterestMargin({ name: "main", op: "configure", nimfigures: [50, 1000, 20] })));
    lines.push(attempt("query-before-configure", () => netInterestMargin({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-nimfigures", () => netInterestMargin({ name: "other", op: "configure", nimfigures: [] } as unknown as NetInterestMarginSpec)));
    lines.push(attempt("bad-probe", () => netInterestMargin({ name: "main", op: "query", probe: 0 } as unknown as NetInterestMarginSpec)));
    lines.push(attempt("nimfigures-on-query", () => netInterestMargin({ name: "main", op: "query", nimfigures: [50, 1000, 20], probe: 1 } as unknown as NetInterestMarginSpec)));
    lines.push(attempt("secret-name", () => netInterestMargin({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => netInterestMargin({ name: "main", op: "status", password: "x" } as unknown as NetInterestMarginSpec)));
    lines.push(attempt("unknown-field", () => netInterestMargin({ name: "main", op: "status", retries: 3 } as unknown as NetInterestMarginSpec)));
    lines.push(`clean ${describe(netInterestMargin({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(netInterestMargin({ name: "main", op: "configure", nimfigures: [50, 1000, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NetInterestMarginSpec, NetInterestMarginResult>("netInterestMargin", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NetInterestMarginSpec, NetInterestMarginResult>("netInterestMargin", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-nimfigures", () =>
      trap<NetInterestMarginSpec, NetInterestMarginResult>("netInterestMargin", { name: "other", op: "configure", nimfigures: [] })));
    lines.push(`clean ${describe(netInterestMargin({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(netInterestMargin({ name: "main", op: "configure", nimfigures: [50, 1000, 20] })));
    const g = gate({ question: "finish net-interest-margin?" });
    const status = netInterestMargin({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
