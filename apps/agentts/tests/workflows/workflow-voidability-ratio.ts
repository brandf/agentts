// voidability-ratio trap test workflow (sequence 2026-12-25ci slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  voidabilityRatio,
  type VoidabilityRatioResult,
  type VoidabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface VoidabilityRatioInput { mode: string; label: string }
export interface VoidabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: VoidabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: VoidabilityRatioInput,
): VoidabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(voidabilityRatio({ name: "main", op: "configure", voidabilityfigures: [640, 1000, 270] })));
    lines.push(describe(voidabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(voidabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(voidabilityRatio({ name: "main", op: "configure", voidabilityfigures: [640, 1000, 270] })));
    lines.push(attempt("bad-op", () => voidabilityRatio({ name: "main", op: "peek" } as unknown as VoidabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => voidabilityRatio({ name: "main", op: "configure", voidabilityfigures: [640, 1000, 270] })));
    lines.push(attempt("query-before-configure", () => voidabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-voidabilityfigures", () => voidabilityRatio({ name: "other", op: "configure", voidabilityfigures: [] } as unknown as VoidabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => voidabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as VoidabilityRatioSpec)));
    lines.push(attempt("voidabilityfigures-on-query", () => voidabilityRatio({ name: "main", op: "query", voidabilityfigures: [640, 1000, 270], probe: 1 } as unknown as VoidabilityRatioSpec)));
    lines.push(attempt("secret-name", () => voidabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => voidabilityRatio({ name: "main", op: "status", password: "x" } as unknown as VoidabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => voidabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as VoidabilityRatioSpec)));
    lines.push(`clean ${describe(voidabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(voidabilityRatio({ name: "main", op: "configure", voidabilityfigures: [640, 1000, 270] })));
    lines.push(attempt("direct-garbage", () =>
      trap<VoidabilityRatioSpec, VoidabilityRatioResult>("voidabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<VoidabilityRatioSpec, VoidabilityRatioResult>("voidabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-voidabilityfigures", () =>
      trap<VoidabilityRatioSpec, VoidabilityRatioResult>("voidabilityRatio", { name: "other", op: "configure", voidabilityfigures: [] })));
    lines.push(`clean ${describe(voidabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(voidabilityRatio({ name: "main", op: "configure", voidabilityfigures: [640, 1000, 270] })));
    const g = gate({ question: "finish voidability-ratio?" });
    const status = voidabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
