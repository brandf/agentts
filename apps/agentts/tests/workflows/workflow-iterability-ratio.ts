// iterability-ratio trap test workflow (sequence 2026-12-25bu slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  iterabilityRatio,
  type IterabilityRatioResult,
  type IterabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface IterabilityRatioInput { mode: string; label: string }
export interface IterabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: IterabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: IterabilityRatioInput,
): IterabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(iterabilityRatio({ name: "main", op: "configure", iterabilityfigures: [830, 1000, 540] })));
    lines.push(describe(iterabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(iterabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(iterabilityRatio({ name: "main", op: "configure", iterabilityfigures: [830, 1000, 540] })));
    lines.push(attempt("bad-op", () => iterabilityRatio({ name: "main", op: "peek" } as unknown as IterabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => iterabilityRatio({ name: "main", op: "configure", iterabilityfigures: [830, 1000, 540] })));
    lines.push(attempt("query-before-configure", () => iterabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-iterabilityfigures", () => iterabilityRatio({ name: "other", op: "configure", iterabilityfigures: [] } as unknown as IterabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => iterabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as IterabilityRatioSpec)));
    lines.push(attempt("iterabilityfigures-on-query", () => iterabilityRatio({ name: "main", op: "query", iterabilityfigures: [830, 1000, 540], probe: 1 } as unknown as IterabilityRatioSpec)));
    lines.push(attempt("secret-name", () => iterabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => iterabilityRatio({ name: "main", op: "status", password: "x" } as unknown as IterabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => iterabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as IterabilityRatioSpec)));
    lines.push(`clean ${describe(iterabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(iterabilityRatio({ name: "main", op: "configure", iterabilityfigures: [830, 1000, 540] })));
    lines.push(attempt("direct-garbage", () =>
      trap<IterabilityRatioSpec, IterabilityRatioResult>("iterabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<IterabilityRatioSpec, IterabilityRatioResult>("iterabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterabilityfigures", () =>
      trap<IterabilityRatioSpec, IterabilityRatioResult>("iterabilityRatio", { name: "other", op: "configure", iterabilityfigures: [] })));
    lines.push(`clean ${describe(iterabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(iterabilityRatio({ name: "main", op: "configure", iterabilityfigures: [830, 1000, 540] })));
    const g = gate({ question: "finish iterability-ratio?" });
    const status = iterabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
