// translatability-ratio trap test workflow (sequence 2026-12-25cs slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  translatabilityRatio,
  type TranslatabilityRatioResult,
  type TranslatabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TranslatabilityRatioInput { mode: string; label: string }
export interface TranslatabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TranslatabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TranslatabilityRatioInput,
): TranslatabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(translatabilityRatio({ name: "main", op: "configure", translatabilityfigures: [570, 1000, 310] })));
    lines.push(describe(translatabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(translatabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(translatabilityRatio({ name: "main", op: "configure", translatabilityfigures: [570, 1000, 310] })));
    lines.push(attempt("bad-op", () => translatabilityRatio({ name: "main", op: "peek" } as unknown as TranslatabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => translatabilityRatio({ name: "main", op: "configure", translatabilityfigures: [570, 1000, 310] })));
    lines.push(attempt("query-before-configure", () => translatabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-translatabilityfigures", () => translatabilityRatio({ name: "other", op: "configure", translatabilityfigures: [] } as unknown as TranslatabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => translatabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as TranslatabilityRatioSpec)));
    lines.push(attempt("translatabilityfigures-on-query", () => translatabilityRatio({ name: "main", op: "query", translatabilityfigures: [570, 1000, 310], probe: 1 } as unknown as TranslatabilityRatioSpec)));
    lines.push(attempt("secret-name", () => translatabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => translatabilityRatio({ name: "main", op: "status", password: "x" } as unknown as TranslatabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => translatabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as TranslatabilityRatioSpec)));
    lines.push(`clean ${describe(translatabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(translatabilityRatio({ name: "main", op: "configure", translatabilityfigures: [570, 1000, 310] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TranslatabilityRatioSpec, TranslatabilityRatioResult>("translatabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TranslatabilityRatioSpec, TranslatabilityRatioResult>("translatabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-translatabilityfigures", () =>
      trap<TranslatabilityRatioSpec, TranslatabilityRatioResult>("translatabilityRatio", { name: "other", op: "configure", translatabilityfigures: [] })));
    lines.push(`clean ${describe(translatabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(translatabilityRatio({ name: "main", op: "configure", translatabilityfigures: [570, 1000, 310] })));
    const g = gate({ question: "finish translatability-ratio?" });
    const status = translatabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
