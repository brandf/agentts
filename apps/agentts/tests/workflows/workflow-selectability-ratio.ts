// selectability-ratio trap test workflow (sequence 2026-12-25bn slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  selectabilityRatio,
  type SelectabilityRatioResult,
  type SelectabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SelectabilityRatioInput { mode: string; label: string }
export interface SelectabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SelectabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SelectabilityRatioInput,
): SelectabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(selectabilityRatio({ name: "main", op: "configure", selectabilityfigures: [790, 1000, 560] })));
    lines.push(describe(selectabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(selectabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(selectabilityRatio({ name: "main", op: "configure", selectabilityfigures: [790, 1000, 560] })));
    lines.push(attempt("bad-op", () => selectabilityRatio({ name: "main", op: "peek" } as unknown as SelectabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => selectabilityRatio({ name: "main", op: "configure", selectabilityfigures: [790, 1000, 560] })));
    lines.push(attempt("query-before-configure", () => selectabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-selectabilityfigures", () => selectabilityRatio({ name: "other", op: "configure", selectabilityfigures: [] } as unknown as SelectabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => selectabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SelectabilityRatioSpec)));
    lines.push(attempt("selectabilityfigures-on-query", () => selectabilityRatio({ name: "main", op: "query", selectabilityfigures: [790, 1000, 560], probe: 1 } as unknown as SelectabilityRatioSpec)));
    lines.push(attempt("secret-name", () => selectabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => selectabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SelectabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => selectabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SelectabilityRatioSpec)));
    lines.push(`clean ${describe(selectabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(selectabilityRatio({ name: "main", op: "configure", selectabilityfigures: [790, 1000, 560] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SelectabilityRatioSpec, SelectabilityRatioResult>("selectabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SelectabilityRatioSpec, SelectabilityRatioResult>("selectabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-selectabilityfigures", () =>
      trap<SelectabilityRatioSpec, SelectabilityRatioResult>("selectabilityRatio", { name: "other", op: "configure", selectabilityfigures: [] })));
    lines.push(`clean ${describe(selectabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(selectabilityRatio({ name: "main", op: "configure", selectabilityfigures: [790, 1000, 560] })));
    const g = gate({ question: "finish selectability-ratio?" });
    const status = selectabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
