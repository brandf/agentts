// crossreferencability-ratio trap test workflow (sequence 2026-12-25ct slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  crossreferencabilityRatio,
  type CrossreferencabilityRatioResult,
  type CrossreferencabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CrossreferencabilityRatioInput { mode: string; label: string }
export interface CrossreferencabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CrossreferencabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CrossreferencabilityRatioInput,
): CrossreferencabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(crossreferencabilityRatio({ name: "main", op: "configure", crossreferencabilityfigures: [580, 1000, 260] })));
    lines.push(describe(crossreferencabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(crossreferencabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(crossreferencabilityRatio({ name: "main", op: "configure", crossreferencabilityfigures: [580, 1000, 260] })));
    lines.push(attempt("bad-op", () => crossreferencabilityRatio({ name: "main", op: "peek" } as unknown as CrossreferencabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => crossreferencabilityRatio({ name: "main", op: "configure", crossreferencabilityfigures: [580, 1000, 260] })));
    lines.push(attempt("query-before-configure", () => crossreferencabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-crossreferencabilityfigures", () => crossreferencabilityRatio({ name: "other", op: "configure", crossreferencabilityfigures: [] } as unknown as CrossreferencabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => crossreferencabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CrossreferencabilityRatioSpec)));
    lines.push(attempt("crossreferencabilityfigures-on-query", () => crossreferencabilityRatio({ name: "main", op: "query", crossreferencabilityfigures: [580, 1000, 260], probe: 1 } as unknown as CrossreferencabilityRatioSpec)));
    lines.push(attempt("secret-name", () => crossreferencabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => crossreferencabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CrossreferencabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => crossreferencabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CrossreferencabilityRatioSpec)));
    lines.push(`clean ${describe(crossreferencabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(crossreferencabilityRatio({ name: "main", op: "configure", crossreferencabilityfigures: [580, 1000, 260] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CrossreferencabilityRatioSpec, CrossreferencabilityRatioResult>("crossreferencabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CrossreferencabilityRatioSpec, CrossreferencabilityRatioResult>("crossreferencabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-crossreferencabilityfigures", () =>
      trap<CrossreferencabilityRatioSpec, CrossreferencabilityRatioResult>("crossreferencabilityRatio", { name: "other", op: "configure", crossreferencabilityfigures: [] })));
    lines.push(`clean ${describe(crossreferencabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(crossreferencabilityRatio({ name: "main", op: "configure", crossreferencabilityfigures: [580, 1000, 260] })));
    const g = gate({ question: "finish crossreferencability-ratio?" });
    const status = crossreferencabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
