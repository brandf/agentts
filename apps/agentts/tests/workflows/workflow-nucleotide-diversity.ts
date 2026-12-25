// nucleotide-diversity trap test workflow (sequence 2026-12-25u slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  nucleotideDiversity,
  type NucleotideDiversityResult,
  type NucleotideDiversitySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NucleotideDiversityInput { mode: string; label: string }
export interface NucleotideDiversityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NucleotideDiversityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NucleotideDiversityInput,
): NucleotideDiversityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(nucleotideDiversity({ name: "main", op: "configure", differences: [[0, 2, 4, 6], [2, 0, 4, 6], [4, 4, 0, 2], [6, 6, 2, 0]], length: 1000 })));
    lines.push(describe(nucleotideDiversity({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(nucleotideDiversity({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(nucleotideDiversity({ name: "main", op: "configure", differences: [[0, 2, 4, 6], [2, 0, 4, 6], [4, 4, 0, 2], [6, 6, 2, 0]], length: 1000 })));
    lines.push(attempt("bad-op", () => nucleotideDiversity({ name: "main", op: "peek" } as unknown as NucleotideDiversitySpec)));
    lines.push(attempt("reconfigure", () => nucleotideDiversity({ name: "main", op: "configure", differences: [[0, 2, 4, 6], [2, 0, 4, 6], [4, 4, 0, 2], [6, 6, 2, 0]], length: 1000 })));
    lines.push(attempt("query-before-configure", () => nucleotideDiversity({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-differences", () => nucleotideDiversity({ name: "other", op: "configure", differences: [], length: 1000 } as unknown as NucleotideDiversitySpec)));
    lines.push(attempt("bad-length", () => nucleotideDiversity({ name: "other", op: "configure", differences: [[0, 2, 4, 6], [2, 0, 4, 6], [4, 4, 0, 2], [6, 6, 2, 0]], length: 0 } as unknown as NucleotideDiversitySpec)));
    lines.push(attempt("bad-probe", () => nucleotideDiversity({ name: "main", op: "query", probe: 0 } as unknown as NucleotideDiversitySpec)));
    lines.push(attempt("differences-on-query", () => nucleotideDiversity({ name: "main", op: "query", differences: [[0, 2, 4, 6], [2, 0, 4, 6], [4, 4, 0, 2], [6, 6, 2, 0]], probe: 1 } as unknown as NucleotideDiversitySpec)));
    lines.push(attempt("secret-name", () => nucleotideDiversity({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => nucleotideDiversity({ name: "main", op: "status", password: "x" } as unknown as NucleotideDiversitySpec)));
    lines.push(attempt("unknown-field", () => nucleotideDiversity({ name: "main", op: "status", retries: 3 } as unknown as NucleotideDiversitySpec)));
    lines.push(`clean ${describe(nucleotideDiversity({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(nucleotideDiversity({ name: "main", op: "configure", differences: [[0, 2, 4, 6], [2, 0, 4, 6], [4, 4, 0, 2], [6, 6, 2, 0]], length: 1000 })));
    lines.push(attempt("direct-garbage", () =>
      trap<NucleotideDiversitySpec, NucleotideDiversityResult>("nucleotideDiversity", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NucleotideDiversitySpec, NucleotideDiversityResult>("nucleotideDiversity", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-length", () =>
      trap<NucleotideDiversitySpec, NucleotideDiversityResult>("nucleotideDiversity", { name: "other", op: "configure", differences: [[0, 2, 4, 6], [2, 0, 4, 6], [4, 4, 0, 2], [6, 6, 2, 0]], length: 0 })));
    lines.push(`clean ${describe(nucleotideDiversity({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(nucleotideDiversity({ name: "main", op: "configure", differences: [[0, 2, 4, 6], [2, 0, 4, 6], [4, 4, 0, 2], [6, 6, 2, 0]], length: 1000 })));
    const g = gate({ question: "finish nucleotide-diversity?" });
    const status = nucleotideDiversity({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
