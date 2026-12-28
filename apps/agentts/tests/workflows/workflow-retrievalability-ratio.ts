// retrievalability-ratio trap test workflow (sequence 2026-12-25cz slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  retrievalabilityRatio,
  type RetrievalabilityRatioResult,
  type RetrievalabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RetrievalabilityRatioInput { mode: string; label: string }
export interface RetrievalabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RetrievalabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RetrievalabilityRatioInput,
): RetrievalabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(retrievalabilityRatio({ name: "main", op: "configure", retrievalabilityfigures: [790, 1000, 420] })));
    lines.push(describe(retrievalabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(retrievalabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(retrievalabilityRatio({ name: "main", op: "configure", retrievalabilityfigures: [790, 1000, 420] })));
    lines.push(attempt("bad-op", () => retrievalabilityRatio({ name: "main", op: "peek" } as unknown as RetrievalabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => retrievalabilityRatio({ name: "main", op: "configure", retrievalabilityfigures: [790, 1000, 420] })));
    lines.push(attempt("query-before-configure", () => retrievalabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-retrievalabilityfigures", () => retrievalabilityRatio({ name: "other", op: "configure", retrievalabilityfigures: [] } as unknown as RetrievalabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => retrievalabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RetrievalabilityRatioSpec)));
    lines.push(attempt("retrievalabilityfigures-on-query", () => retrievalabilityRatio({ name: "main", op: "query", retrievalabilityfigures: [790, 1000, 420], probe: 1 } as unknown as RetrievalabilityRatioSpec)));
    lines.push(attempt("secret-name", () => retrievalabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => retrievalabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RetrievalabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => retrievalabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RetrievalabilityRatioSpec)));
    lines.push(`clean ${describe(retrievalabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(retrievalabilityRatio({ name: "main", op: "configure", retrievalabilityfigures: [790, 1000, 420] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RetrievalabilityRatioSpec, RetrievalabilityRatioResult>("retrievalabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RetrievalabilityRatioSpec, RetrievalabilityRatioResult>("retrievalabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-retrievalabilityfigures", () =>
      trap<RetrievalabilityRatioSpec, RetrievalabilityRatioResult>("retrievalabilityRatio", { name: "other", op: "configure", retrievalabilityfigures: [] })));
    lines.push(`clean ${describe(retrievalabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(retrievalabilityRatio({ name: "main", op: "configure", retrievalabilityfigures: [790, 1000, 420] })));
    const g = gate({ question: "finish retrievalability-ratio?" });
    const status = retrievalabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
