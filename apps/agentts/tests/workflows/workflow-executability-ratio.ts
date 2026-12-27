// executability-ratio trap test workflow (sequence 2026-12-25bw slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  executabilityRatio,
  type ExecutabilityRatioResult,
  type ExecutabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExecutabilityRatioInput { mode: string; label: string }
export interface ExecutabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExecutabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExecutabilityRatioInput,
): ExecutabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(executabilityRatio({ name: "main", op: "configure", executabilityfigures: [870, 1000, 540] })));
    lines.push(describe(executabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(executabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(executabilityRatio({ name: "main", op: "configure", executabilityfigures: [870, 1000, 540] })));
    lines.push(attempt("bad-op", () => executabilityRatio({ name: "main", op: "peek" } as unknown as ExecutabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => executabilityRatio({ name: "main", op: "configure", executabilityfigures: [870, 1000, 540] })));
    lines.push(attempt("query-before-configure", () => executabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-executabilityfigures", () => executabilityRatio({ name: "other", op: "configure", executabilityfigures: [] } as unknown as ExecutabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => executabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ExecutabilityRatioSpec)));
    lines.push(attempt("executabilityfigures-on-query", () => executabilityRatio({ name: "main", op: "query", executabilityfigures: [870, 1000, 540], probe: 1 } as unknown as ExecutabilityRatioSpec)));
    lines.push(attempt("secret-name", () => executabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => executabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ExecutabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => executabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ExecutabilityRatioSpec)));
    lines.push(`clean ${describe(executabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(executabilityRatio({ name: "main", op: "configure", executabilityfigures: [870, 1000, 540] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExecutabilityRatioSpec, ExecutabilityRatioResult>("executabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExecutabilityRatioSpec, ExecutabilityRatioResult>("executabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-executabilityfigures", () =>
      trap<ExecutabilityRatioSpec, ExecutabilityRatioResult>("executabilityRatio", { name: "other", op: "configure", executabilityfigures: [] })));
    lines.push(`clean ${describe(executabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(executabilityRatio({ name: "main", op: "configure", executabilityfigures: [870, 1000, 540] })));
    const g = gate({ question: "finish executability-ratio?" });
    const status = executabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
