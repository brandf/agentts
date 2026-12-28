// bindingability-ratio trap test workflow (sequence 2026-12-25cw slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bindingabilityRatio,
  type BindingabilityRatioResult,
  type BindingabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BindingabilityRatioInput { mode: string; label: string }
export interface BindingabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BindingabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BindingabilityRatioInput,
): BindingabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bindingabilityRatio({ name: "main", op: "configure", bindingabilityfigures: [710, 1000, 380] })));
    lines.push(describe(bindingabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bindingabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bindingabilityRatio({ name: "main", op: "configure", bindingabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("bad-op", () => bindingabilityRatio({ name: "main", op: "peek" } as unknown as BindingabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => bindingabilityRatio({ name: "main", op: "configure", bindingabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => bindingabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-bindingabilityfigures", () => bindingabilityRatio({ name: "other", op: "configure", bindingabilityfigures: [] } as unknown as BindingabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => bindingabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BindingabilityRatioSpec)));
    lines.push(attempt("bindingabilityfigures-on-query", () => bindingabilityRatio({ name: "main", op: "query", bindingabilityfigures: [710, 1000, 380], probe: 1 } as unknown as BindingabilityRatioSpec)));
    lines.push(attempt("secret-name", () => bindingabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bindingabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BindingabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => bindingabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BindingabilityRatioSpec)));
    lines.push(`clean ${describe(bindingabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bindingabilityRatio({ name: "main", op: "configure", bindingabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BindingabilityRatioSpec, BindingabilityRatioResult>("bindingabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BindingabilityRatioSpec, BindingabilityRatioResult>("bindingabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-bindingabilityfigures", () =>
      trap<BindingabilityRatioSpec, BindingabilityRatioResult>("bindingabilityRatio", { name: "other", op: "configure", bindingabilityfigures: [] })));
    lines.push(`clean ${describe(bindingabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bindingabilityRatio({ name: "main", op: "configure", bindingabilityfigures: [710, 1000, 380] })));
    const g = gate({ question: "finish bindingability-ratio?" });
    const status = bindingabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
