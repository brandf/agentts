// q10-temperature-coefficient trap test workflow (sequence 2026-12-25x slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  q10TemperatureCoefficient,
  type Q10TemperatureCoefficientResult,
  type Q10TemperatureCoefficientSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface Q10TemperatureCoefficientInput { mode: string; label: string }
export interface Q10TemperatureCoefficientOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: Q10TemperatureCoefficientResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: Q10TemperatureCoefficientInput,
): Q10TemperatureCoefficientOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(q10TemperatureCoefficient({ name: "main", op: "configure", thermal: [10, 10, 40, 30] })));
    lines.push(describe(q10TemperatureCoefficient({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(q10TemperatureCoefficient({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(q10TemperatureCoefficient({ name: "main", op: "configure", thermal: [10, 10, 40, 30] })));
    lines.push(attempt("bad-op", () => q10TemperatureCoefficient({ name: "main", op: "peek" } as unknown as Q10TemperatureCoefficientSpec)));
    lines.push(attempt("reconfigure", () => q10TemperatureCoefficient({ name: "main", op: "configure", thermal: [10, 10, 40, 30] })));
    lines.push(attempt("query-before-configure", () => q10TemperatureCoefficient({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-thermal", () => q10TemperatureCoefficient({ name: "other", op: "configure", thermal: [] } as unknown as Q10TemperatureCoefficientSpec)));
    lines.push(attempt("bad-probe", () => q10TemperatureCoefficient({ name: "main", op: "query", probe: 0 } as unknown as Q10TemperatureCoefficientSpec)));
    lines.push(attempt("thermal-on-query", () => q10TemperatureCoefficient({ name: "main", op: "query", thermal: [10, 10, 40, 30], probe: 1 } as unknown as Q10TemperatureCoefficientSpec)));
    lines.push(attempt("secret-name", () => q10TemperatureCoefficient({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => q10TemperatureCoefficient({ name: "main", op: "status", password: "x" } as unknown as Q10TemperatureCoefficientSpec)));
    lines.push(attempt("unknown-field", () => q10TemperatureCoefficient({ name: "main", op: "status", retries: 3 } as unknown as Q10TemperatureCoefficientSpec)));
    lines.push(`clean ${describe(q10TemperatureCoefficient({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(q10TemperatureCoefficient({ name: "main", op: "configure", thermal: [10, 10, 40, 30] })));
    lines.push(attempt("direct-garbage", () =>
      trap<Q10TemperatureCoefficientSpec, Q10TemperatureCoefficientResult>("q10TemperatureCoefficient", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<Q10TemperatureCoefficientSpec, Q10TemperatureCoefficientResult>("q10TemperatureCoefficient", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-thermal", () =>
      trap<Q10TemperatureCoefficientSpec, Q10TemperatureCoefficientResult>("q10TemperatureCoefficient", { name: "other", op: "configure", thermal: [] })));
    lines.push(`clean ${describe(q10TemperatureCoefficient({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(q10TemperatureCoefficient({ name: "main", op: "configure", thermal: [10, 10, 40, 30] })));
    const g = gate({ question: "finish q10-temperature-coefficient?" });
    const status = q10TemperatureCoefficient({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
