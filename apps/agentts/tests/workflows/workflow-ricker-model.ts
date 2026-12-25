// ricker-model trap test workflow (sequence 2026-12-25w slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rickerModel,
  type RickerModelResult,
  type RickerModelSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RickerModelInput { mode: string; label: string }
export interface RickerModelOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RickerModelResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RickerModelInput,
): RickerModelOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rickerModel({ name: "main", op: "configure", population: [100, 0.5, 1000] })));
    lines.push(describe(rickerModel({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(rickerModel({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rickerModel({ name: "main", op: "configure", population: [100, 0.5, 1000] })));
    lines.push(attempt("bad-op", () => rickerModel({ name: "main", op: "peek" } as unknown as RickerModelSpec)));
    lines.push(attempt("reconfigure", () => rickerModel({ name: "main", op: "configure", population: [100, 0.5, 1000] })));
    lines.push(attempt("query-before-configure", () => rickerModel({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-population", () => rickerModel({ name: "other", op: "configure", population: [] } as unknown as RickerModelSpec)));
    lines.push(attempt("bad-probe", () => rickerModel({ name: "main", op: "query", probe: 0 } as unknown as RickerModelSpec)));
    lines.push(attempt("population-on-query", () => rickerModel({ name: "main", op: "query", population: [100, 0.5, 1000], probe: 1 } as unknown as RickerModelSpec)));
    lines.push(attempt("secret-name", () => rickerModel({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rickerModel({ name: "main", op: "status", password: "x" } as unknown as RickerModelSpec)));
    lines.push(attempt("unknown-field", () => rickerModel({ name: "main", op: "status", retries: 3 } as unknown as RickerModelSpec)));
    lines.push(`clean ${describe(rickerModel({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rickerModel({ name: "main", op: "configure", population: [100, 0.5, 1000] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RickerModelSpec, RickerModelResult>("rickerModel", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RickerModelSpec, RickerModelResult>("rickerModel", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-population", () =>
      trap<RickerModelSpec, RickerModelResult>("rickerModel", { name: "other", op: "configure", population: [] })));
    lines.push(`clean ${describe(rickerModel({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rickerModel({ name: "main", op: "configure", population: [100, 0.5, 1000] })));
    const g = gate({ question: "finish ricker-model?" });
    const status = rickerModel({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
