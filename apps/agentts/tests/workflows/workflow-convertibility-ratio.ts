// convertibility-ratio trap test workflow (sequence 2026-12-25cj slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  convertibilityRatio,
  type ConvertibilityRatioResult,
  type ConvertibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConvertibilityRatioInput { mode: string; label: string }
export interface ConvertibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ConvertibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ConvertibilityRatioInput,
): ConvertibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(convertibilityRatio({ name: "main", op: "configure", convertibilityfigures: [860, 1000, 590] })));
    lines.push(describe(convertibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(convertibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(convertibilityRatio({ name: "main", op: "configure", convertibilityfigures: [860, 1000, 590] })));
    lines.push(attempt("bad-op", () => convertibilityRatio({ name: "main", op: "peek" } as unknown as ConvertibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => convertibilityRatio({ name: "main", op: "configure", convertibilityfigures: [860, 1000, 590] })));
    lines.push(attempt("query-before-configure", () => convertibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-convertibilityfigures", () => convertibilityRatio({ name: "other", op: "configure", convertibilityfigures: [] } as unknown as ConvertibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => convertibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ConvertibilityRatioSpec)));
    lines.push(attempt("convertibilityfigures-on-query", () => convertibilityRatio({ name: "main", op: "query", convertibilityfigures: [860, 1000, 590], probe: 1 } as unknown as ConvertibilityRatioSpec)));
    lines.push(attempt("secret-name", () => convertibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => convertibilityRatio({ name: "main", op: "status", password: "x" } as unknown as ConvertibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => convertibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ConvertibilityRatioSpec)));
    lines.push(`clean ${describe(convertibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(convertibilityRatio({ name: "main", op: "configure", convertibilityfigures: [860, 1000, 590] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ConvertibilityRatioSpec, ConvertibilityRatioResult>("convertibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConvertibilityRatioSpec, ConvertibilityRatioResult>("convertibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-convertibilityfigures", () =>
      trap<ConvertibilityRatioSpec, ConvertibilityRatioResult>("convertibilityRatio", { name: "other", op: "configure", convertibilityfigures: [] })));
    lines.push(`clean ${describe(convertibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(convertibilityRatio({ name: "main", op: "configure", convertibilityfigures: [860, 1000, 590] })));
    const g = gate({ question: "finish convertibility-ratio?" });
    const status = convertibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
