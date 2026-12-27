// attestability-ratio trap test workflow (sequence 2026-12-25ca slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  attestabilityRatio,
  type AttestabilityRatioResult,
  type AttestabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AttestabilityRatioInput { mode: string; label: string }
export interface AttestabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AttestabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AttestabilityRatioInput,
): AttestabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(attestabilityRatio({ name: "main", op: "configure", attestabilityfigures: [860, 1000, 580] })));
    lines.push(describe(attestabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(attestabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(attestabilityRatio({ name: "main", op: "configure", attestabilityfigures: [860, 1000, 580] })));
    lines.push(attempt("bad-op", () => attestabilityRatio({ name: "main", op: "peek" } as unknown as AttestabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => attestabilityRatio({ name: "main", op: "configure", attestabilityfigures: [860, 1000, 580] })));
    lines.push(attempt("query-before-configure", () => attestabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-attestabilityfigures", () => attestabilityRatio({ name: "other", op: "configure", attestabilityfigures: [] } as unknown as AttestabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => attestabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AttestabilityRatioSpec)));
    lines.push(attempt("attestabilityfigures-on-query", () => attestabilityRatio({ name: "main", op: "query", attestabilityfigures: [860, 1000, 580], probe: 1 } as unknown as AttestabilityRatioSpec)));
    lines.push(attempt("secret-name", () => attestabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => attestabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AttestabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => attestabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AttestabilityRatioSpec)));
    lines.push(`clean ${describe(attestabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(attestabilityRatio({ name: "main", op: "configure", attestabilityfigures: [860, 1000, 580] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AttestabilityRatioSpec, AttestabilityRatioResult>("attestabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AttestabilityRatioSpec, AttestabilityRatioResult>("attestabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-attestabilityfigures", () =>
      trap<AttestabilityRatioSpec, AttestabilityRatioResult>("attestabilityRatio", { name: "other", op: "configure", attestabilityfigures: [] })));
    lines.push(`clean ${describe(attestabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(attestabilityRatio({ name: "main", op: "configure", attestabilityfigures: [860, 1000, 580] })));
    const g = gate({ question: "finish attestability-ratio?" });
    const status = attestabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
