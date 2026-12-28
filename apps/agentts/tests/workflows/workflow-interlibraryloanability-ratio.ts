// interlibraryloanability-ratio trap test workflow (sequence 2026-12-25cw slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  interlibraryloanabilityRatio,
  type InterlibraryloanabilityRatioResult,
  type InterlibraryloanabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InterlibraryloanabilityRatioInput { mode: string; label: string }
export interface InterlibraryloanabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InterlibraryloanabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InterlibraryloanabilityRatioInput,
): InterlibraryloanabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(interlibraryloanabilityRatio({ name: "main", op: "configure", interlibraryloanabilityfigures: [640, 1000, 310] })));
    lines.push(describe(interlibraryloanabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(interlibraryloanabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(interlibraryloanabilityRatio({ name: "main", op: "configure", interlibraryloanabilityfigures: [640, 1000, 310] })));
    lines.push(attempt("bad-op", () => interlibraryloanabilityRatio({ name: "main", op: "peek" } as unknown as InterlibraryloanabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => interlibraryloanabilityRatio({ name: "main", op: "configure", interlibraryloanabilityfigures: [640, 1000, 310] })));
    lines.push(attempt("query-before-configure", () => interlibraryloanabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-interlibraryloanabilityfigures", () => interlibraryloanabilityRatio({ name: "other", op: "configure", interlibraryloanabilityfigures: [] } as unknown as InterlibraryloanabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => interlibraryloanabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as InterlibraryloanabilityRatioSpec)));
    lines.push(attempt("interlibraryloanabilityfigures-on-query", () => interlibraryloanabilityRatio({ name: "main", op: "query", interlibraryloanabilityfigures: [640, 1000, 310], probe: 1 } as unknown as InterlibraryloanabilityRatioSpec)));
    lines.push(attempt("secret-name", () => interlibraryloanabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => interlibraryloanabilityRatio({ name: "main", op: "status", password: "x" } as unknown as InterlibraryloanabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => interlibraryloanabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as InterlibraryloanabilityRatioSpec)));
    lines.push(`clean ${describe(interlibraryloanabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(interlibraryloanabilityRatio({ name: "main", op: "configure", interlibraryloanabilityfigures: [640, 1000, 310] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InterlibraryloanabilityRatioSpec, InterlibraryloanabilityRatioResult>("interlibraryloanabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InterlibraryloanabilityRatioSpec, InterlibraryloanabilityRatioResult>("interlibraryloanabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-interlibraryloanabilityfigures", () =>
      trap<InterlibraryloanabilityRatioSpec, InterlibraryloanabilityRatioResult>("interlibraryloanabilityRatio", { name: "other", op: "configure", interlibraryloanabilityfigures: [] })));
    lines.push(`clean ${describe(interlibraryloanabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(interlibraryloanabilityRatio({ name: "main", op: "configure", interlibraryloanabilityfigures: [640, 1000, 310] })));
    const g = gate({ question: "finish interlibraryloanability-ratio?" });
    const status = interlibraryloanabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
