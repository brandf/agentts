// net-margin trap test workflow (sequence 2026-12-25af slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  netMargin,
  type NetMarginResult,
  type NetMarginSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NetMarginInput { mode: string; label: string }
export interface NetMarginOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NetMarginResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NetMarginInput,
): NetMarginOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(netMargin({ name: "main", op: "configure", profitfigures: [30, 200, 50] })));
    lines.push(describe(netMargin({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(netMargin({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(netMargin({ name: "main", op: "configure", profitfigures: [30, 200, 50] })));
    lines.push(attempt("bad-op", () => netMargin({ name: "main", op: "peek" } as unknown as NetMarginSpec)));
    lines.push(attempt("reconfigure", () => netMargin({ name: "main", op: "configure", profitfigures: [30, 200, 50] })));
    lines.push(attempt("query-before-configure", () => netMargin({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-profitfigures", () => netMargin({ name: "other", op: "configure", profitfigures: [] } as unknown as NetMarginSpec)));
    lines.push(attempt("bad-probe", () => netMargin({ name: "main", op: "query", probe: 0 } as unknown as NetMarginSpec)));
    lines.push(attempt("profitfigures-on-query", () => netMargin({ name: "main", op: "query", profitfigures: [30, 200, 50], probe: 1 } as unknown as NetMarginSpec)));
    lines.push(attempt("secret-name", () => netMargin({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => netMargin({ name: "main", op: "status", password: "x" } as unknown as NetMarginSpec)));
    lines.push(attempt("unknown-field", () => netMargin({ name: "main", op: "status", retries: 3 } as unknown as NetMarginSpec)));
    lines.push(`clean ${describe(netMargin({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(netMargin({ name: "main", op: "configure", profitfigures: [30, 200, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NetMarginSpec, NetMarginResult>("netMargin", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NetMarginSpec, NetMarginResult>("netMargin", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-profitfigures", () =>
      trap<NetMarginSpec, NetMarginResult>("netMargin", { name: "other", op: "configure", profitfigures: [] })));
    lines.push(`clean ${describe(netMargin({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(netMargin({ name: "main", op: "configure", profitfigures: [30, 200, 50] })));
    const g = gate({ question: "finish net-margin?" });
    const status = netMargin({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
