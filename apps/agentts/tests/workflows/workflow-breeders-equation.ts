// breeders-equation trap test workflow (sequence 2026-12-25v slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  breedersEquation,
  type BreedersEquationResult,
  type BreedersEquationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BreedersEquationInput { mode: string; label: string }
export interface BreedersEquationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BreedersEquationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BreedersEquationInput,
): BreedersEquationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(breedersEquation({ name: "main", op: "configure", selection: [0.4, 12.5, 100] })));
    lines.push(describe(breedersEquation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(breedersEquation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(breedersEquation({ name: "main", op: "configure", selection: [0.4, 12.5, 100] })));
    lines.push(attempt("bad-op", () => breedersEquation({ name: "main", op: "peek" } as unknown as BreedersEquationSpec)));
    lines.push(attempt("reconfigure", () => breedersEquation({ name: "main", op: "configure", selection: [0.4, 12.5, 100] })));
    lines.push(attempt("query-before-configure", () => breedersEquation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-selection", () => breedersEquation({ name: "other", op: "configure", selection: [] } as unknown as BreedersEquationSpec)));
    lines.push(attempt("bad-probe", () => breedersEquation({ name: "main", op: "query", probe: 0 } as unknown as BreedersEquationSpec)));
    lines.push(attempt("selection-on-query", () => breedersEquation({ name: "main", op: "query", selection: [0.4, 12.5, 100], probe: 1 } as unknown as BreedersEquationSpec)));
    lines.push(attempt("secret-name", () => breedersEquation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => breedersEquation({ name: "main", op: "status", password: "x" } as unknown as BreedersEquationSpec)));
    lines.push(attempt("unknown-field", () => breedersEquation({ name: "main", op: "status", retries: 3 } as unknown as BreedersEquationSpec)));
    lines.push(`clean ${describe(breedersEquation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(breedersEquation({ name: "main", op: "configure", selection: [0.4, 12.5, 100] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BreedersEquationSpec, BreedersEquationResult>("breedersEquation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BreedersEquationSpec, BreedersEquationResult>("breedersEquation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-selection", () =>
      trap<BreedersEquationSpec, BreedersEquationResult>("breedersEquation", { name: "other", op: "configure", selection: [] })));
    lines.push(`clean ${describe(breedersEquation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(breedersEquation({ name: "main", op: "configure", selection: [0.4, 12.5, 100] })));
    const g = gate({ question: "finish breeders-equation?" });
    const status = breedersEquation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
