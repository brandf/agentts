// vacuumsealability-ratio trap test workflow (sequence 2026-12-25dh slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  vacuumsealabilityRatio,
  type VacuumsealabilityRatioResult,
  type VacuumsealabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface VacuumsealabilityRatioInput { mode: string; label: string }
export interface VacuumsealabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: VacuumsealabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: VacuumsealabilityRatioInput,
): VacuumsealabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(vacuumsealabilityRatio({ name: "main", op: "configure", vacuumsealabilityfigures: [790, 1000, 460] })));
    lines.push(describe(vacuumsealabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(vacuumsealabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(vacuumsealabilityRatio({ name: "main", op: "configure", vacuumsealabilityfigures: [790, 1000, 460] })));
    lines.push(attempt("bad-op", () => vacuumsealabilityRatio({ name: "main", op: "peek" } as unknown as VacuumsealabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => vacuumsealabilityRatio({ name: "main", op: "configure", vacuumsealabilityfigures: [790, 1000, 460] })));
    lines.push(attempt("query-before-configure", () => vacuumsealabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-vacuumsealabilityfigures", () => vacuumsealabilityRatio({ name: "other", op: "configure", vacuumsealabilityfigures: [] } as unknown as VacuumsealabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => vacuumsealabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as VacuumsealabilityRatioSpec)));
    lines.push(attempt("vacuumsealabilityfigures-on-query", () => vacuumsealabilityRatio({ name: "main", op: "query", vacuumsealabilityfigures: [790, 1000, 460], probe: 1 } as unknown as VacuumsealabilityRatioSpec)));
    lines.push(attempt("secret-name", () => vacuumsealabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => vacuumsealabilityRatio({ name: "main", op: "status", password: "x" } as unknown as VacuumsealabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => vacuumsealabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as VacuumsealabilityRatioSpec)));
    lines.push(`clean ${describe(vacuumsealabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(vacuumsealabilityRatio({ name: "main", op: "configure", vacuumsealabilityfigures: [790, 1000, 460] })));
    lines.push(attempt("direct-garbage", () =>
      trap<VacuumsealabilityRatioSpec, VacuumsealabilityRatioResult>("vacuumsealabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<VacuumsealabilityRatioSpec, VacuumsealabilityRatioResult>("vacuumsealabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-vacuumsealabilityfigures", () =>
      trap<VacuumsealabilityRatioSpec, VacuumsealabilityRatioResult>("vacuumsealabilityRatio", { name: "other", op: "configure", vacuumsealabilityfigures: [] })));
    lines.push(`clean ${describe(vacuumsealabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(vacuumsealabilityRatio({ name: "main", op: "configure", vacuumsealabilityfigures: [790, 1000, 460] })));
    const g = gate({ question: "finish vacuumsealability-ratio?" });
    const status = vacuumsealabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
