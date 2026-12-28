// charability-ratio trap test workflow (sequence 2026-12-25df slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  charabilityRatio,
  type CharabilityRatioResult,
  type CharabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CharabilityRatioInput { mode: string; label: string }
export interface CharabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CharabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CharabilityRatioInput,
): CharabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(charabilityRatio({ name: "main", op: "configure", charabilityfigures: [590, 1000, 240] })));
    lines.push(describe(charabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(charabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(charabilityRatio({ name: "main", op: "configure", charabilityfigures: [590, 1000, 240] })));
    lines.push(attempt("bad-op", () => charabilityRatio({ name: "main", op: "peek" } as unknown as CharabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => charabilityRatio({ name: "main", op: "configure", charabilityfigures: [590, 1000, 240] })));
    lines.push(attempt("query-before-configure", () => charabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-charabilityfigures", () => charabilityRatio({ name: "other", op: "configure", charabilityfigures: [] } as unknown as CharabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => charabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CharabilityRatioSpec)));
    lines.push(attempt("charabilityfigures-on-query", () => charabilityRatio({ name: "main", op: "query", charabilityfigures: [590, 1000, 240], probe: 1 } as unknown as CharabilityRatioSpec)));
    lines.push(attempt("secret-name", () => charabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => charabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CharabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => charabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CharabilityRatioSpec)));
    lines.push(`clean ${describe(charabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(charabilityRatio({ name: "main", op: "configure", charabilityfigures: [590, 1000, 240] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CharabilityRatioSpec, CharabilityRatioResult>("charabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CharabilityRatioSpec, CharabilityRatioResult>("charabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-charabilityfigures", () =>
      trap<CharabilityRatioSpec, CharabilityRatioResult>("charabilityRatio", { name: "other", op: "configure", charabilityfigures: [] })));
    lines.push(`clean ${describe(charabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(charabilityRatio({ name: "main", op: "configure", charabilityfigures: [590, 1000, 240] })));
    const g = gate({ question: "finish charability-ratio?" });
    const status = charabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
