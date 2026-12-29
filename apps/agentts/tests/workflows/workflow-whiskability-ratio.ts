// whiskability-ratio trap test workflow (sequence 2026-12-25dj slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  whiskabilityRatio,
  type WhiskabilityRatioResult,
  type WhiskabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WhiskabilityRatioInput { mode: string; label: string }
export interface WhiskabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WhiskabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WhiskabilityRatioInput,
): WhiskabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(whiskabilityRatio({ name: "main", op: "configure", whiskabilityfigures: [730, 1000, 490] })));
    lines.push(describe(whiskabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(whiskabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(whiskabilityRatio({ name: "main", op: "configure", whiskabilityfigures: [730, 1000, 490] })));
    lines.push(attempt("bad-op", () => whiskabilityRatio({ name: "main", op: "peek" } as unknown as WhiskabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => whiskabilityRatio({ name: "main", op: "configure", whiskabilityfigures: [730, 1000, 490] })));
    lines.push(attempt("query-before-configure", () => whiskabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-whiskabilityfigures", () => whiskabilityRatio({ name: "other", op: "configure", whiskabilityfigures: [] } as unknown as WhiskabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => whiskabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as WhiskabilityRatioSpec)));
    lines.push(attempt("whiskabilityfigures-on-query", () => whiskabilityRatio({ name: "main", op: "query", whiskabilityfigures: [730, 1000, 490], probe: 1 } as unknown as WhiskabilityRatioSpec)));
    lines.push(attempt("secret-name", () => whiskabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => whiskabilityRatio({ name: "main", op: "status", password: "x" } as unknown as WhiskabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => whiskabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as WhiskabilityRatioSpec)));
    lines.push(`clean ${describe(whiskabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(whiskabilityRatio({ name: "main", op: "configure", whiskabilityfigures: [730, 1000, 490] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WhiskabilityRatioSpec, WhiskabilityRatioResult>("whiskabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WhiskabilityRatioSpec, WhiskabilityRatioResult>("whiskabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-whiskabilityfigures", () =>
      trap<WhiskabilityRatioSpec, WhiskabilityRatioResult>("whiskabilityRatio", { name: "other", op: "configure", whiskabilityfigures: [] })));
    lines.push(`clean ${describe(whiskabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(whiskabilityRatio({ name: "main", op: "configure", whiskabilityfigures: [730, 1000, 490] })));
    const g = gate({ question: "finish whiskability-ratio?" });
    const status = whiskabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
