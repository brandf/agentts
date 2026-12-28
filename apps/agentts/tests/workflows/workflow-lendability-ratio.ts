// lendability-ratio trap test workflow (sequence 2026-12-25cu slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  lendabilityRatio,
  type LendabilityRatioResult,
  type LendabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LendabilityRatioInput { mode: string; label: string }
export interface LendabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LendabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LendabilityRatioInput,
): LendabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lendabilityRatio({ name: "main", op: "configure", lendabilityfigures: [610, 1000, 280] })));
    lines.push(describe(lendabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(lendabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lendabilityRatio({ name: "main", op: "configure", lendabilityfigures: [610, 1000, 280] })));
    lines.push(attempt("bad-op", () => lendabilityRatio({ name: "main", op: "peek" } as unknown as LendabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => lendabilityRatio({ name: "main", op: "configure", lendabilityfigures: [610, 1000, 280] })));
    lines.push(attempt("query-before-configure", () => lendabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-lendabilityfigures", () => lendabilityRatio({ name: "other", op: "configure", lendabilityfigures: [] } as unknown as LendabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => lendabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as LendabilityRatioSpec)));
    lines.push(attempt("lendabilityfigures-on-query", () => lendabilityRatio({ name: "main", op: "query", lendabilityfigures: [610, 1000, 280], probe: 1 } as unknown as LendabilityRatioSpec)));
    lines.push(attempt("secret-name", () => lendabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => lendabilityRatio({ name: "main", op: "status", password: "x" } as unknown as LendabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => lendabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as LendabilityRatioSpec)));
    lines.push(`clean ${describe(lendabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lendabilityRatio({ name: "main", op: "configure", lendabilityfigures: [610, 1000, 280] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LendabilityRatioSpec, LendabilityRatioResult>("lendabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LendabilityRatioSpec, LendabilityRatioResult>("lendabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-lendabilityfigures", () =>
      trap<LendabilityRatioSpec, LendabilityRatioResult>("lendabilityRatio", { name: "other", op: "configure", lendabilityfigures: [] })));
    lines.push(`clean ${describe(lendabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lendabilityRatio({ name: "main", op: "configure", lendabilityfigures: [610, 1000, 280] })));
    const g = gate({ question: "finish lendability-ratio?" });
    const status = lendabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
