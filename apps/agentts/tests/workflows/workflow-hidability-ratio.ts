// hidability-ratio trap test workflow (sequence 2026-12-25bp slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hidabilityRatio,
  type HidabilityRatioResult,
  type HidabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HidabilityRatioInput { mode: string; label: string }
export interface HidabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HidabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HidabilityRatioInput,
): HidabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hidabilityRatio({ name: "main", op: "configure", hidabilityfigures: [670, 1000, 410] })));
    lines.push(describe(hidabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hidabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hidabilityRatio({ name: "main", op: "configure", hidabilityfigures: [670, 1000, 410] })));
    lines.push(attempt("bad-op", () => hidabilityRatio({ name: "main", op: "peek" } as unknown as HidabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => hidabilityRatio({ name: "main", op: "configure", hidabilityfigures: [670, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => hidabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-hidabilityfigures", () => hidabilityRatio({ name: "other", op: "configure", hidabilityfigures: [] } as unknown as HidabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => hidabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as HidabilityRatioSpec)));
    lines.push(attempt("hidabilityfigures-on-query", () => hidabilityRatio({ name: "main", op: "query", hidabilityfigures: [670, 1000, 410], probe: 1 } as unknown as HidabilityRatioSpec)));
    lines.push(attempt("secret-name", () => hidabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hidabilityRatio({ name: "main", op: "status", password: "x" } as unknown as HidabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => hidabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as HidabilityRatioSpec)));
    lines.push(`clean ${describe(hidabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hidabilityRatio({ name: "main", op: "configure", hidabilityfigures: [670, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HidabilityRatioSpec, HidabilityRatioResult>("hidabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HidabilityRatioSpec, HidabilityRatioResult>("hidabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-hidabilityfigures", () =>
      trap<HidabilityRatioSpec, HidabilityRatioResult>("hidabilityRatio", { name: "other", op: "configure", hidabilityfigures: [] })));
    lines.push(`clean ${describe(hidabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hidabilityRatio({ name: "main", op: "configure", hidabilityfigures: [670, 1000, 410] })));
    const g = gate({ question: "finish hidability-ratio?" });
    const status = hidabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
