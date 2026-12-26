// morbidity-ratio trap test workflow (sequence 2026-12-25as slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  morbidityRatio,
  type MorbidityRatioResult,
  type MorbidityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MorbidityRatioInput { mode: string; label: string }
export interface MorbidityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MorbidityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MorbidityRatioInput,
): MorbidityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(morbidityRatio({ name: "main", op: "configure", morbidityfigures: [130, 1000, 90] })));
    lines.push(describe(morbidityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(morbidityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(morbidityRatio({ name: "main", op: "configure", morbidityfigures: [130, 1000, 90] })));
    lines.push(attempt("bad-op", () => morbidityRatio({ name: "main", op: "peek" } as unknown as MorbidityRatioSpec)));
    lines.push(attempt("reconfigure", () => morbidityRatio({ name: "main", op: "configure", morbidityfigures: [130, 1000, 90] })));
    lines.push(attempt("query-before-configure", () => morbidityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-morbidityfigures", () => morbidityRatio({ name: "other", op: "configure", morbidityfigures: [] } as unknown as MorbidityRatioSpec)));
    lines.push(attempt("bad-probe", () => morbidityRatio({ name: "main", op: "query", probe: 0 } as unknown as MorbidityRatioSpec)));
    lines.push(attempt("morbidityfigures-on-query", () => morbidityRatio({ name: "main", op: "query", morbidityfigures: [130, 1000, 90], probe: 1 } as unknown as MorbidityRatioSpec)));
    lines.push(attempt("secret-name", () => morbidityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => morbidityRatio({ name: "main", op: "status", password: "x" } as unknown as MorbidityRatioSpec)));
    lines.push(attempt("unknown-field", () => morbidityRatio({ name: "main", op: "status", retries: 3 } as unknown as MorbidityRatioSpec)));
    lines.push(`clean ${describe(morbidityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(morbidityRatio({ name: "main", op: "configure", morbidityfigures: [130, 1000, 90] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MorbidityRatioSpec, MorbidityRatioResult>("morbidityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MorbidityRatioSpec, MorbidityRatioResult>("morbidityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-morbidityfigures", () =>
      trap<MorbidityRatioSpec, MorbidityRatioResult>("morbidityRatio", { name: "other", op: "configure", morbidityfigures: [] })));
    lines.push(`clean ${describe(morbidityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(morbidityRatio({ name: "main", op: "configure", morbidityfigures: [130, 1000, 90] })));
    const g = gate({ question: "finish morbidity-ratio?" });
    const status = morbidityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
