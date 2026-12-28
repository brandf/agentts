// provenanceability-ratio trap test workflow (sequence 2026-12-25cx slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  provenanceabilityRatio,
  type ProvenanceabilityRatioResult,
  type ProvenanceabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ProvenanceabilityRatioInput { mode: string; label: string }
export interface ProvenanceabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ProvenanceabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ProvenanceabilityRatioInput,
): ProvenanceabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(provenanceabilityRatio({ name: "main", op: "configure", provenanceabilityfigures: [660, 1000, 280] })));
    lines.push(describe(provenanceabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(provenanceabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(provenanceabilityRatio({ name: "main", op: "configure", provenanceabilityfigures: [660, 1000, 280] })));
    lines.push(attempt("bad-op", () => provenanceabilityRatio({ name: "main", op: "peek" } as unknown as ProvenanceabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => provenanceabilityRatio({ name: "main", op: "configure", provenanceabilityfigures: [660, 1000, 280] })));
    lines.push(attempt("query-before-configure", () => provenanceabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-provenanceabilityfigures", () => provenanceabilityRatio({ name: "other", op: "configure", provenanceabilityfigures: [] } as unknown as ProvenanceabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => provenanceabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ProvenanceabilityRatioSpec)));
    lines.push(attempt("provenanceabilityfigures-on-query", () => provenanceabilityRatio({ name: "main", op: "query", provenanceabilityfigures: [660, 1000, 280], probe: 1 } as unknown as ProvenanceabilityRatioSpec)));
    lines.push(attempt("secret-name", () => provenanceabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => provenanceabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ProvenanceabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => provenanceabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ProvenanceabilityRatioSpec)));
    lines.push(`clean ${describe(provenanceabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(provenanceabilityRatio({ name: "main", op: "configure", provenanceabilityfigures: [660, 1000, 280] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ProvenanceabilityRatioSpec, ProvenanceabilityRatioResult>("provenanceabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ProvenanceabilityRatioSpec, ProvenanceabilityRatioResult>("provenanceabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-provenanceabilityfigures", () =>
      trap<ProvenanceabilityRatioSpec, ProvenanceabilityRatioResult>("provenanceabilityRatio", { name: "other", op: "configure", provenanceabilityfigures: [] })));
    lines.push(`clean ${describe(provenanceabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(provenanceabilityRatio({ name: "main", op: "configure", provenanceabilityfigures: [660, 1000, 280] })));
    const g = gate({ question: "finish provenanceability-ratio?" });
    const status = provenanceabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
