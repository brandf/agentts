// pinnability-ratio trap test workflow (sequence 2026-12-25bl slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pinnabilityRatio,
  type PinnabilityRatioResult,
  type PinnabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PinnabilityRatioInput { mode: string; label: string }
export interface PinnabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PinnabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PinnabilityRatioInput,
): PinnabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pinnabilityRatio({ name: "main", op: "configure", pinnabilityfigures: [560, 1000, 310] })));
    lines.push(describe(pinnabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(pinnabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pinnabilityRatio({ name: "main", op: "configure", pinnabilityfigures: [560, 1000, 310] })));
    lines.push(attempt("bad-op", () => pinnabilityRatio({ name: "main", op: "peek" } as unknown as PinnabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => pinnabilityRatio({ name: "main", op: "configure", pinnabilityfigures: [560, 1000, 310] })));
    lines.push(attempt("query-before-configure", () => pinnabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pinnabilityfigures", () => pinnabilityRatio({ name: "other", op: "configure", pinnabilityfigures: [] } as unknown as PinnabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => pinnabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PinnabilityRatioSpec)));
    lines.push(attempt("pinnabilityfigures-on-query", () => pinnabilityRatio({ name: "main", op: "query", pinnabilityfigures: [560, 1000, 310], probe: 1 } as unknown as PinnabilityRatioSpec)));
    lines.push(attempt("secret-name", () => pinnabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pinnabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PinnabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => pinnabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PinnabilityRatioSpec)));
    lines.push(`clean ${describe(pinnabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pinnabilityRatio({ name: "main", op: "configure", pinnabilityfigures: [560, 1000, 310] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PinnabilityRatioSpec, PinnabilityRatioResult>("pinnabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PinnabilityRatioSpec, PinnabilityRatioResult>("pinnabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-pinnabilityfigures", () =>
      trap<PinnabilityRatioSpec, PinnabilityRatioResult>("pinnabilityRatio", { name: "other", op: "configure", pinnabilityfigures: [] })));
    lines.push(`clean ${describe(pinnabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pinnabilityRatio({ name: "main", op: "configure", pinnabilityfigures: [560, 1000, 310] })));
    const g = gate({ question: "finish pinnability-ratio?" });
    const status = pinnabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
