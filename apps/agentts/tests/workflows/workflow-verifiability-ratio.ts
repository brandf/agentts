// verifiability-ratio trap test workflow (sequence 2026-12-25bd slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  verifiabilityRatio,
  type VerifiabilityRatioResult,
  type VerifiabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface VerifiabilityRatioInput { mode: string; label: string }
export interface VerifiabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: VerifiabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: VerifiabilityRatioInput,
): VerifiabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(verifiabilityRatio({ name: "main", op: "configure", verifiabilityfigures: [870, 1000, 730] })));
    lines.push(describe(verifiabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(verifiabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(verifiabilityRatio({ name: "main", op: "configure", verifiabilityfigures: [870, 1000, 730] })));
    lines.push(attempt("bad-op", () => verifiabilityRatio({ name: "main", op: "peek" } as unknown as VerifiabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => verifiabilityRatio({ name: "main", op: "configure", verifiabilityfigures: [870, 1000, 730] })));
    lines.push(attempt("query-before-configure", () => verifiabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-verifiabilityfigures", () => verifiabilityRatio({ name: "other", op: "configure", verifiabilityfigures: [] } as unknown as VerifiabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => verifiabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as VerifiabilityRatioSpec)));
    lines.push(attempt("verifiabilityfigures-on-query", () => verifiabilityRatio({ name: "main", op: "query", verifiabilityfigures: [870, 1000, 730], probe: 1 } as unknown as VerifiabilityRatioSpec)));
    lines.push(attempt("secret-name", () => verifiabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => verifiabilityRatio({ name: "main", op: "status", password: "x" } as unknown as VerifiabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => verifiabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as VerifiabilityRatioSpec)));
    lines.push(`clean ${describe(verifiabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(verifiabilityRatio({ name: "main", op: "configure", verifiabilityfigures: [870, 1000, 730] })));
    lines.push(attempt("direct-garbage", () =>
      trap<VerifiabilityRatioSpec, VerifiabilityRatioResult>("verifiabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<VerifiabilityRatioSpec, VerifiabilityRatioResult>("verifiabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-verifiabilityfigures", () =>
      trap<VerifiabilityRatioSpec, VerifiabilityRatioResult>("verifiabilityRatio", { name: "other", op: "configure", verifiabilityfigures: [] })));
    lines.push(`clean ${describe(verifiabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(verifiabilityRatio({ name: "main", op: "configure", verifiabilityfigures: [870, 1000, 730] })));
    const g = gate({ question: "finish verifiability-ratio?" });
    const status = verifiabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
