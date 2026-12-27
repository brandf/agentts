// vetoability-ratio trap test workflow (sequence 2026-12-25ca slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  vetoabilityRatio,
  type VetoabilityRatioResult,
  type VetoabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface VetoabilityRatioInput { mode: string; label: string }
export interface VetoabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: VetoabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: VetoabilityRatioInput,
): VetoabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(vetoabilityRatio({ name: "main", op: "configure", vetoabilityfigures: [620, 1000, 340] })));
    lines.push(describe(vetoabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(vetoabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(vetoabilityRatio({ name: "main", op: "configure", vetoabilityfigures: [620, 1000, 340] })));
    lines.push(attempt("bad-op", () => vetoabilityRatio({ name: "main", op: "peek" } as unknown as VetoabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => vetoabilityRatio({ name: "main", op: "configure", vetoabilityfigures: [620, 1000, 340] })));
    lines.push(attempt("query-before-configure", () => vetoabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-vetoabilityfigures", () => vetoabilityRatio({ name: "other", op: "configure", vetoabilityfigures: [] } as unknown as VetoabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => vetoabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as VetoabilityRatioSpec)));
    lines.push(attempt("vetoabilityfigures-on-query", () => vetoabilityRatio({ name: "main", op: "query", vetoabilityfigures: [620, 1000, 340], probe: 1 } as unknown as VetoabilityRatioSpec)));
    lines.push(attempt("secret-name", () => vetoabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => vetoabilityRatio({ name: "main", op: "status", password: "x" } as unknown as VetoabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => vetoabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as VetoabilityRatioSpec)));
    lines.push(`clean ${describe(vetoabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(vetoabilityRatio({ name: "main", op: "configure", vetoabilityfigures: [620, 1000, 340] })));
    lines.push(attempt("direct-garbage", () =>
      trap<VetoabilityRatioSpec, VetoabilityRatioResult>("vetoabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<VetoabilityRatioSpec, VetoabilityRatioResult>("vetoabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-vetoabilityfigures", () =>
      trap<VetoabilityRatioSpec, VetoabilityRatioResult>("vetoabilityRatio", { name: "other", op: "configure", vetoabilityfigures: [] })));
    lines.push(`clean ${describe(vetoabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(vetoabilityRatio({ name: "main", op: "configure", vetoabilityfigures: [620, 1000, 340] })));
    const g = gate({ question: "finish vetoability-ratio?" });
    const status = vetoabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
