// stewability-ratio trap test workflow (sequence 2026-12-25dd slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  stewabilityRatio,
  type StewabilityRatioResult,
  type StewabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StewabilityRatioInput { mode: string; label: string }
export interface StewabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: StewabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: StewabilityRatioInput,
): StewabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(stewabilityRatio({ name: "main", op: "configure", stewabilityfigures: [590, 1000, 240] })));
    lines.push(describe(stewabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(stewabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(stewabilityRatio({ name: "main", op: "configure", stewabilityfigures: [590, 1000, 240] })));
    lines.push(attempt("bad-op", () => stewabilityRatio({ name: "main", op: "peek" } as unknown as StewabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => stewabilityRatio({ name: "main", op: "configure", stewabilityfigures: [590, 1000, 240] })));
    lines.push(attempt("query-before-configure", () => stewabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-stewabilityfigures", () => stewabilityRatio({ name: "other", op: "configure", stewabilityfigures: [] } as unknown as StewabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => stewabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as StewabilityRatioSpec)));
    lines.push(attempt("stewabilityfigures-on-query", () => stewabilityRatio({ name: "main", op: "query", stewabilityfigures: [590, 1000, 240], probe: 1 } as unknown as StewabilityRatioSpec)));
    lines.push(attempt("secret-name", () => stewabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => stewabilityRatio({ name: "main", op: "status", password: "x" } as unknown as StewabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => stewabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as StewabilityRatioSpec)));
    lines.push(`clean ${describe(stewabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(stewabilityRatio({ name: "main", op: "configure", stewabilityfigures: [590, 1000, 240] })));
    lines.push(attempt("direct-garbage", () =>
      trap<StewabilityRatioSpec, StewabilityRatioResult>("stewabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StewabilityRatioSpec, StewabilityRatioResult>("stewabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-stewabilityfigures", () =>
      trap<StewabilityRatioSpec, StewabilityRatioResult>("stewabilityRatio", { name: "other", op: "configure", stewabilityfigures: [] })));
    lines.push(`clean ${describe(stewabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(stewabilityRatio({ name: "main", op: "configure", stewabilityfigures: [590, 1000, 240] })));
    const g = gate({ question: "finish stewability-ratio?" });
    const status = stewabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
