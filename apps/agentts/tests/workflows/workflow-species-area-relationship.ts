// species-area-relationship trap test workflow (sequence 2026-12-25w slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  speciesAreaRelationship,
  type SpeciesAreaRelationshipResult,
  type SpeciesAreaRelationshipSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SpeciesAreaRelationshipInput { mode: string; label: string }
export interface SpeciesAreaRelationshipOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SpeciesAreaRelationshipResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SpeciesAreaRelationshipInput,
): SpeciesAreaRelationshipOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(speciesAreaRelationship({ name: "main", op: "configure", scaling: [10, 100, 0.25] })));
    lines.push(describe(speciesAreaRelationship({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(speciesAreaRelationship({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(speciesAreaRelationship({ name: "main", op: "configure", scaling: [10, 100, 0.25] })));
    lines.push(attempt("bad-op", () => speciesAreaRelationship({ name: "main", op: "peek" } as unknown as SpeciesAreaRelationshipSpec)));
    lines.push(attempt("reconfigure", () => speciesAreaRelationship({ name: "main", op: "configure", scaling: [10, 100, 0.25] })));
    lines.push(attempt("query-before-configure", () => speciesAreaRelationship({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-scaling", () => speciesAreaRelationship({ name: "other", op: "configure", scaling: [] } as unknown as SpeciesAreaRelationshipSpec)));
    lines.push(attempt("bad-probe", () => speciesAreaRelationship({ name: "main", op: "query", probe: 0 } as unknown as SpeciesAreaRelationshipSpec)));
    lines.push(attempt("scaling-on-query", () => speciesAreaRelationship({ name: "main", op: "query", scaling: [10, 100, 0.25], probe: 1 } as unknown as SpeciesAreaRelationshipSpec)));
    lines.push(attempt("secret-name", () => speciesAreaRelationship({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => speciesAreaRelationship({ name: "main", op: "status", password: "x" } as unknown as SpeciesAreaRelationshipSpec)));
    lines.push(attempt("unknown-field", () => speciesAreaRelationship({ name: "main", op: "status", retries: 3 } as unknown as SpeciesAreaRelationshipSpec)));
    lines.push(`clean ${describe(speciesAreaRelationship({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(speciesAreaRelationship({ name: "main", op: "configure", scaling: [10, 100, 0.25] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SpeciesAreaRelationshipSpec, SpeciesAreaRelationshipResult>("speciesAreaRelationship", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SpeciesAreaRelationshipSpec, SpeciesAreaRelationshipResult>("speciesAreaRelationship", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-scaling", () =>
      trap<SpeciesAreaRelationshipSpec, SpeciesAreaRelationshipResult>("speciesAreaRelationship", { name: "other", op: "configure", scaling: [] })));
    lines.push(`clean ${describe(speciesAreaRelationship({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(speciesAreaRelationship({ name: "main", op: "configure", scaling: [10, 100, 0.25] })));
    const g = gate({ question: "finish species-area-relationship?" });
    const status = speciesAreaRelationship({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
