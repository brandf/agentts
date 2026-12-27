// rotatability-ratio trap test workflow (sequence 2026-12-25bo slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rotatabilityRatio,
  type RotatabilityRatioResult,
  type RotatabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RotatabilityRatioInput { mode: string; label: string }
export interface RotatabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RotatabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RotatabilityRatioInput,
): RotatabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rotatabilityRatio({ name: "main", op: "configure", rotatabilityfigures: [570, 1000, 320] })));
    lines.push(describe(rotatabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(rotatabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rotatabilityRatio({ name: "main", op: "configure", rotatabilityfigures: [570, 1000, 320] })));
    lines.push(attempt("bad-op", () => rotatabilityRatio({ name: "main", op: "peek" } as unknown as RotatabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => rotatabilityRatio({ name: "main", op: "configure", rotatabilityfigures: [570, 1000, 320] })));
    lines.push(attempt("query-before-configure", () => rotatabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rotatabilityfigures", () => rotatabilityRatio({ name: "other", op: "configure", rotatabilityfigures: [] } as unknown as RotatabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => rotatabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RotatabilityRatioSpec)));
    lines.push(attempt("rotatabilityfigures-on-query", () => rotatabilityRatio({ name: "main", op: "query", rotatabilityfigures: [570, 1000, 320], probe: 1 } as unknown as RotatabilityRatioSpec)));
    lines.push(attempt("secret-name", () => rotatabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rotatabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RotatabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => rotatabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RotatabilityRatioSpec)));
    lines.push(`clean ${describe(rotatabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rotatabilityRatio({ name: "main", op: "configure", rotatabilityfigures: [570, 1000, 320] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RotatabilityRatioSpec, RotatabilityRatioResult>("rotatabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RotatabilityRatioSpec, RotatabilityRatioResult>("rotatabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rotatabilityfigures", () =>
      trap<RotatabilityRatioSpec, RotatabilityRatioResult>("rotatabilityRatio", { name: "other", op: "configure", rotatabilityfigures: [] })));
    lines.push(`clean ${describe(rotatabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rotatabilityRatio({ name: "main", op: "configure", rotatabilityfigures: [570, 1000, 320] })));
    const g = gate({ question: "finish rotatability-ratio?" });
    const status = rotatabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
