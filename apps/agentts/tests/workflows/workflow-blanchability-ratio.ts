// blanchability-ratio trap test workflow (sequence 2026-12-25dd slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  blanchabilityRatio,
  type BlanchabilityRatioResult,
  type BlanchabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BlanchabilityRatioInput { mode: string; label: string }
export interface BlanchabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BlanchabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BlanchabilityRatioInput,
): BlanchabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(blanchabilityRatio({ name: "main", op: "configure", blanchabilityfigures: [880, 1000, 510] })));
    lines.push(describe(blanchabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(blanchabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(blanchabilityRatio({ name: "main", op: "configure", blanchabilityfigures: [880, 1000, 510] })));
    lines.push(attempt("bad-op", () => blanchabilityRatio({ name: "main", op: "peek" } as unknown as BlanchabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => blanchabilityRatio({ name: "main", op: "configure", blanchabilityfigures: [880, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => blanchabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-blanchabilityfigures", () => blanchabilityRatio({ name: "other", op: "configure", blanchabilityfigures: [] } as unknown as BlanchabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => blanchabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BlanchabilityRatioSpec)));
    lines.push(attempt("blanchabilityfigures-on-query", () => blanchabilityRatio({ name: "main", op: "query", blanchabilityfigures: [880, 1000, 510], probe: 1 } as unknown as BlanchabilityRatioSpec)));
    lines.push(attempt("secret-name", () => blanchabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => blanchabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BlanchabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => blanchabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BlanchabilityRatioSpec)));
    lines.push(`clean ${describe(blanchabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(blanchabilityRatio({ name: "main", op: "configure", blanchabilityfigures: [880, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BlanchabilityRatioSpec, BlanchabilityRatioResult>("blanchabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BlanchabilityRatioSpec, BlanchabilityRatioResult>("blanchabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-blanchabilityfigures", () =>
      trap<BlanchabilityRatioSpec, BlanchabilityRatioResult>("blanchabilityRatio", { name: "other", op: "configure", blanchabilityfigures: [] })));
    lines.push(`clean ${describe(blanchabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(blanchabilityRatio({ name: "main", op: "configure", blanchabilityfigures: [880, 1000, 510] })));
    const g = gate({ question: "finish blanchability-ratio?" });
    const status = blanchabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
