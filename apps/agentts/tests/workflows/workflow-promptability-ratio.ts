// promptability-ratio trap test workflow (sequence 2026-12-25by slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  promptabilityRatio,
  type PromptabilityRatioResult,
  type PromptabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PromptabilityRatioInput { mode: string; label: string }
export interface PromptabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PromptabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PromptabilityRatioInput,
): PromptabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(promptabilityRatio({ name: "main", op: "configure", promptabilityfigures: [740, 1000, 460] })));
    lines.push(describe(promptabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(promptabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(promptabilityRatio({ name: "main", op: "configure", promptabilityfigures: [740, 1000, 460] })));
    lines.push(attempt("bad-op", () => promptabilityRatio({ name: "main", op: "peek" } as unknown as PromptabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => promptabilityRatio({ name: "main", op: "configure", promptabilityfigures: [740, 1000, 460] })));
    lines.push(attempt("query-before-configure", () => promptabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-promptabilityfigures", () => promptabilityRatio({ name: "other", op: "configure", promptabilityfigures: [] } as unknown as PromptabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => promptabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PromptabilityRatioSpec)));
    lines.push(attempt("promptabilityfigures-on-query", () => promptabilityRatio({ name: "main", op: "query", promptabilityfigures: [740, 1000, 460], probe: 1 } as unknown as PromptabilityRatioSpec)));
    lines.push(attempt("secret-name", () => promptabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => promptabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PromptabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => promptabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PromptabilityRatioSpec)));
    lines.push(`clean ${describe(promptabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(promptabilityRatio({ name: "main", op: "configure", promptabilityfigures: [740, 1000, 460] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PromptabilityRatioSpec, PromptabilityRatioResult>("promptabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PromptabilityRatioSpec, PromptabilityRatioResult>("promptabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-promptabilityfigures", () =>
      trap<PromptabilityRatioSpec, PromptabilityRatioResult>("promptabilityRatio", { name: "other", op: "configure", promptabilityfigures: [] })));
    lines.push(`clean ${describe(promptabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(promptabilityRatio({ name: "main", op: "configure", promptabilityfigures: [740, 1000, 460] })));
    const g = gate({ question: "finish promptability-ratio?" });
    const status = promptabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
