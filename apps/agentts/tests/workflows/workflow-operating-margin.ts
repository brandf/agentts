// operating-margin trap test workflow (sequence 2026-12-25ae slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  operatingMargin,
  type OperatingMarginResult,
  type OperatingMarginSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OperatingMarginInput { mode: string; label: string }
export interface OperatingMarginOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OperatingMarginResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: OperatingMarginInput,
): OperatingMarginOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(operatingMargin({ name: "main", op: "configure", operatingfigures: [200, 50, 10] })));
    lines.push(describe(operatingMargin({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(operatingMargin({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(operatingMargin({ name: "main", op: "configure", operatingfigures: [200, 50, 10] })));
    lines.push(attempt("bad-op", () => operatingMargin({ name: "main", op: "peek" } as unknown as OperatingMarginSpec)));
    lines.push(attempt("reconfigure", () => operatingMargin({ name: "main", op: "configure", operatingfigures: [200, 50, 10] })));
    lines.push(attempt("query-before-configure", () => operatingMargin({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-operatingfigures", () => operatingMargin({ name: "other", op: "configure", operatingfigures: [] } as unknown as OperatingMarginSpec)));
    lines.push(attempt("bad-probe", () => operatingMargin({ name: "main", op: "query", probe: 0 } as unknown as OperatingMarginSpec)));
    lines.push(attempt("operatingfigures-on-query", () => operatingMargin({ name: "main", op: "query", operatingfigures: [200, 50, 10], probe: 1 } as unknown as OperatingMarginSpec)));
    lines.push(attempt("secret-name", () => operatingMargin({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => operatingMargin({ name: "main", op: "status", password: "x" } as unknown as OperatingMarginSpec)));
    lines.push(attempt("unknown-field", () => operatingMargin({ name: "main", op: "status", retries: 3 } as unknown as OperatingMarginSpec)));
    lines.push(`clean ${describe(operatingMargin({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(operatingMargin({ name: "main", op: "configure", operatingfigures: [200, 50, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<OperatingMarginSpec, OperatingMarginResult>("operatingMargin", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OperatingMarginSpec, OperatingMarginResult>("operatingMargin", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-operatingfigures", () =>
      trap<OperatingMarginSpec, OperatingMarginResult>("operatingMargin", { name: "other", op: "configure", operatingfigures: [] })));
    lines.push(`clean ${describe(operatingMargin({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(operatingMargin({ name: "main", op: "configure", operatingfigures: [200, 50, 10] })));
    const g = gate({ question: "finish operating-margin?" });
    const status = operatingMargin({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
