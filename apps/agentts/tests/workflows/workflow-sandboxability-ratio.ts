// sandboxability-ratio trap test workflow (sequence 2026-12-25ca slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sandboxabilityRatio,
  type SandboxabilityRatioResult,
  type SandboxabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SandboxabilityRatioInput { mode: string; label: string }
export interface SandboxabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SandboxabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SandboxabilityRatioInput,
): SandboxabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sandboxabilityRatio({ name: "main", op: "configure", sandboxabilityfigures: [910, 1000, 630] })));
    lines.push(describe(sandboxabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sandboxabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sandboxabilityRatio({ name: "main", op: "configure", sandboxabilityfigures: [910, 1000, 630] })));
    lines.push(attempt("bad-op", () => sandboxabilityRatio({ name: "main", op: "peek" } as unknown as SandboxabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => sandboxabilityRatio({ name: "main", op: "configure", sandboxabilityfigures: [910, 1000, 630] })));
    lines.push(attempt("query-before-configure", () => sandboxabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sandboxabilityfigures", () => sandboxabilityRatio({ name: "other", op: "configure", sandboxabilityfigures: [] } as unknown as SandboxabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => sandboxabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SandboxabilityRatioSpec)));
    lines.push(attempt("sandboxabilityfigures-on-query", () => sandboxabilityRatio({ name: "main", op: "query", sandboxabilityfigures: [910, 1000, 630], probe: 1 } as unknown as SandboxabilityRatioSpec)));
    lines.push(attempt("secret-name", () => sandboxabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sandboxabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SandboxabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => sandboxabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SandboxabilityRatioSpec)));
    lines.push(`clean ${describe(sandboxabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sandboxabilityRatio({ name: "main", op: "configure", sandboxabilityfigures: [910, 1000, 630] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SandboxabilityRatioSpec, SandboxabilityRatioResult>("sandboxabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SandboxabilityRatioSpec, SandboxabilityRatioResult>("sandboxabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sandboxabilityfigures", () =>
      trap<SandboxabilityRatioSpec, SandboxabilityRatioResult>("sandboxabilityRatio", { name: "other", op: "configure", sandboxabilityfigures: [] })));
    lines.push(`clean ${describe(sandboxabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sandboxabilityRatio({ name: "main", op: "configure", sandboxabilityfigures: [910, 1000, 630] })));
    const g = gate({ question: "finish sandboxability-ratio?" });
    const status = sandboxabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
