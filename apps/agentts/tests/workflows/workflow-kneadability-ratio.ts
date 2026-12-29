// kneadability-ratio trap test workflow (sequence 2026-12-25di slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kneadabilityRatio,
  type KneadabilityRatioResult,
  type KneadabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KneadabilityRatioInput { mode: string; label: string }
export interface KneadabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KneadabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KneadabilityRatioInput,
): KneadabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kneadabilityRatio({ name: "main", op: "configure", kneadabilityfigures: [810, 1000, 540] })));
    lines.push(describe(kneadabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kneadabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kneadabilityRatio({ name: "main", op: "configure", kneadabilityfigures: [810, 1000, 540] })));
    lines.push(attempt("bad-op", () => kneadabilityRatio({ name: "main", op: "peek" } as unknown as KneadabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => kneadabilityRatio({ name: "main", op: "configure", kneadabilityfigures: [810, 1000, 540] })));
    lines.push(attempt("query-before-configure", () => kneadabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-kneadabilityfigures", () => kneadabilityRatio({ name: "other", op: "configure", kneadabilityfigures: [] } as unknown as KneadabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => kneadabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as KneadabilityRatioSpec)));
    lines.push(attempt("kneadabilityfigures-on-query", () => kneadabilityRatio({ name: "main", op: "query", kneadabilityfigures: [810, 1000, 540], probe: 1 } as unknown as KneadabilityRatioSpec)));
    lines.push(attempt("secret-name", () => kneadabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kneadabilityRatio({ name: "main", op: "status", password: "x" } as unknown as KneadabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => kneadabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as KneadabilityRatioSpec)));
    lines.push(`clean ${describe(kneadabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kneadabilityRatio({ name: "main", op: "configure", kneadabilityfigures: [810, 1000, 540] })));
    lines.push(attempt("direct-garbage", () =>
      trap<KneadabilityRatioSpec, KneadabilityRatioResult>("kneadabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KneadabilityRatioSpec, KneadabilityRatioResult>("kneadabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-kneadabilityfigures", () =>
      trap<KneadabilityRatioSpec, KneadabilityRatioResult>("kneadabilityRatio", { name: "other", op: "configure", kneadabilityfigures: [] })));
    lines.push(`clean ${describe(kneadabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kneadabilityRatio({ name: "main", op: "configure", kneadabilityfigures: [810, 1000, 540] })));
    const g = gate({ question: "finish kneadability-ratio?" });
    const status = kneadabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
