// warmability-ratio trap test workflow (sequence 2026-12-25db slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  warmabilityRatio,
  type WarmabilityRatioResult,
  type WarmabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WarmabilityRatioInput { mode: string; label: string }
export interface WarmabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WarmabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WarmabilityRatioInput,
): WarmabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(warmabilityRatio({ name: "main", op: "configure", warmabilityfigures: [750, 1000, 380] })));
    lines.push(describe(warmabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(warmabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(warmabilityRatio({ name: "main", op: "configure", warmabilityfigures: [750, 1000, 380] })));
    lines.push(attempt("bad-op", () => warmabilityRatio({ name: "main", op: "peek" } as unknown as WarmabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => warmabilityRatio({ name: "main", op: "configure", warmabilityfigures: [750, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => warmabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-warmabilityfigures", () => warmabilityRatio({ name: "other", op: "configure", warmabilityfigures: [] } as unknown as WarmabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => warmabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as WarmabilityRatioSpec)));
    lines.push(attempt("warmabilityfigures-on-query", () => warmabilityRatio({ name: "main", op: "query", warmabilityfigures: [750, 1000, 380], probe: 1 } as unknown as WarmabilityRatioSpec)));
    lines.push(attempt("secret-name", () => warmabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => warmabilityRatio({ name: "main", op: "status", password: "x" } as unknown as WarmabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => warmabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as WarmabilityRatioSpec)));
    lines.push(`clean ${describe(warmabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(warmabilityRatio({ name: "main", op: "configure", warmabilityfigures: [750, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WarmabilityRatioSpec, WarmabilityRatioResult>("warmabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WarmabilityRatioSpec, WarmabilityRatioResult>("warmabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-warmabilityfigures", () =>
      trap<WarmabilityRatioSpec, WarmabilityRatioResult>("warmabilityRatio", { name: "other", op: "configure", warmabilityfigures: [] })));
    lines.push(`clean ${describe(warmabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(warmabilityRatio({ name: "main", op: "configure", warmabilityfigures: [750, 1000, 380] })));
    const g = gate({ question: "finish warmability-ratio?" });
    const status = warmabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
