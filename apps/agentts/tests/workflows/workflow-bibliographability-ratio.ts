// bibliographability-ratio trap test workflow (sequence 2026-12-25cu slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bibliographabilityRatio,
  type BibliographabilityRatioResult,
  type BibliographabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BibliographabilityRatioInput { mode: string; label: string }
export interface BibliographabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BibliographabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BibliographabilityRatioInput,
): BibliographabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bibliographabilityRatio({ name: "main", op: "configure", bibliographabilityfigures: [670, 1000, 340] })));
    lines.push(describe(bibliographabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bibliographabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bibliographabilityRatio({ name: "main", op: "configure", bibliographabilityfigures: [670, 1000, 340] })));
    lines.push(attempt("bad-op", () => bibliographabilityRatio({ name: "main", op: "peek" } as unknown as BibliographabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => bibliographabilityRatio({ name: "main", op: "configure", bibliographabilityfigures: [670, 1000, 340] })));
    lines.push(attempt("query-before-configure", () => bibliographabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-bibliographabilityfigures", () => bibliographabilityRatio({ name: "other", op: "configure", bibliographabilityfigures: [] } as unknown as BibliographabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => bibliographabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BibliographabilityRatioSpec)));
    lines.push(attempt("bibliographabilityfigures-on-query", () => bibliographabilityRatio({ name: "main", op: "query", bibliographabilityfigures: [670, 1000, 340], probe: 1 } as unknown as BibliographabilityRatioSpec)));
    lines.push(attempt("secret-name", () => bibliographabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bibliographabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BibliographabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => bibliographabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BibliographabilityRatioSpec)));
    lines.push(`clean ${describe(bibliographabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bibliographabilityRatio({ name: "main", op: "configure", bibliographabilityfigures: [670, 1000, 340] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BibliographabilityRatioSpec, BibliographabilityRatioResult>("bibliographabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BibliographabilityRatioSpec, BibliographabilityRatioResult>("bibliographabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-bibliographabilityfigures", () =>
      trap<BibliographabilityRatioSpec, BibliographabilityRatioResult>("bibliographabilityRatio", { name: "other", op: "configure", bibliographabilityfigures: [] })));
    lines.push(`clean ${describe(bibliographabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bibliographabilityRatio({ name: "main", op: "configure", bibliographabilityfigures: [670, 1000, 340] })));
    const g = gate({ question: "finish bibliographability-ratio?" });
    const status = bibliographabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
