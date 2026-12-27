// movability-ratio trap test workflow (sequence 2026-12-25bq slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  movabilityRatio,
  type MovabilityRatioResult,
  type MovabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MovabilityRatioInput { mode: string; label: string }
export interface MovabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MovabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MovabilityRatioInput,
): MovabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(movabilityRatio({ name: "main", op: "configure", movabilityfigures: [720, 1000, 490] })));
    lines.push(describe(movabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(movabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(movabilityRatio({ name: "main", op: "configure", movabilityfigures: [720, 1000, 490] })));
    lines.push(attempt("bad-op", () => movabilityRatio({ name: "main", op: "peek" } as unknown as MovabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => movabilityRatio({ name: "main", op: "configure", movabilityfigures: [720, 1000, 490] })));
    lines.push(attempt("query-before-configure", () => movabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-movabilityfigures", () => movabilityRatio({ name: "other", op: "configure", movabilityfigures: [] } as unknown as MovabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => movabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MovabilityRatioSpec)));
    lines.push(attempt("movabilityfigures-on-query", () => movabilityRatio({ name: "main", op: "query", movabilityfigures: [720, 1000, 490], probe: 1 } as unknown as MovabilityRatioSpec)));
    lines.push(attempt("secret-name", () => movabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => movabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MovabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => movabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MovabilityRatioSpec)));
    lines.push(`clean ${describe(movabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(movabilityRatio({ name: "main", op: "configure", movabilityfigures: [720, 1000, 490] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MovabilityRatioSpec, MovabilityRatioResult>("movabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MovabilityRatioSpec, MovabilityRatioResult>("movabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-movabilityfigures", () =>
      trap<MovabilityRatioSpec, MovabilityRatioResult>("movabilityRatio", { name: "other", op: "configure", movabilityfigures: [] })));
    lines.push(`clean ${describe(movabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(movabilityRatio({ name: "main", op: "configure", movabilityfigures: [720, 1000, 490] })));
    const g = gate({ question: "finish movability-ratio?" });
    const status = movabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
