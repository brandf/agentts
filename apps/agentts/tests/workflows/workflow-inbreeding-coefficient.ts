// inbreeding-coefficient trap test workflow (sequence 2026-12-25u slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  inbreedingCoefficient,
  type InbreedingCoefficientResult,
  type InbreedingCoefficientSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InbreedingCoefficientInput { mode: string; label: string }
export interface InbreedingCoefficientOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InbreedingCoefficientResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InbreedingCoefficientInput,
): InbreedingCoefficientOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(inbreedingCoefficient({ name: "main", op: "configure", genotypes: [50, 20, 30] })));
    lines.push(describe(inbreedingCoefficient({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(inbreedingCoefficient({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(inbreedingCoefficient({ name: "main", op: "configure", genotypes: [50, 20, 30] })));
    lines.push(attempt("bad-op", () => inbreedingCoefficient({ name: "main", op: "peek" } as unknown as InbreedingCoefficientSpec)));
    lines.push(attempt("reconfigure", () => inbreedingCoefficient({ name: "main", op: "configure", genotypes: [50, 20, 30] })));
    lines.push(attempt("query-before-configure", () => inbreedingCoefficient({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-genotypes", () => inbreedingCoefficient({ name: "other", op: "configure", genotypes: [] } as unknown as InbreedingCoefficientSpec)));
    lines.push(attempt("bad-probe", () => inbreedingCoefficient({ name: "main", op: "query", probe: 0 } as unknown as InbreedingCoefficientSpec)));
    lines.push(attempt("genotypes-on-query", () => inbreedingCoefficient({ name: "main", op: "query", genotypes: [50, 20, 30], probe: 1 } as unknown as InbreedingCoefficientSpec)));
    lines.push(attempt("secret-name", () => inbreedingCoefficient({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => inbreedingCoefficient({ name: "main", op: "status", password: "x" } as unknown as InbreedingCoefficientSpec)));
    lines.push(attempt("unknown-field", () => inbreedingCoefficient({ name: "main", op: "status", retries: 3 } as unknown as InbreedingCoefficientSpec)));
    lines.push(`clean ${describe(inbreedingCoefficient({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(inbreedingCoefficient({ name: "main", op: "configure", genotypes: [50, 20, 30] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InbreedingCoefficientSpec, InbreedingCoefficientResult>("inbreedingCoefficient", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InbreedingCoefficientSpec, InbreedingCoefficientResult>("inbreedingCoefficient", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-genotypes", () =>
      trap<InbreedingCoefficientSpec, InbreedingCoefficientResult>("inbreedingCoefficient", { name: "other", op: "configure", genotypes: [] })));
    lines.push(`clean ${describe(inbreedingCoefficient({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(inbreedingCoefficient({ name: "main", op: "configure", genotypes: [50, 20, 30] })));
    const g = gate({ question: "finish inbreeding-coefficient?" });
    const status = inbreedingCoefficient({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
