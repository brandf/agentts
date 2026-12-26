// learnability-ratio trap test workflow (sequence 2026-12-25bb slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  learnabilityRatio,
  type LearnabilityRatioResult,
  type LearnabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LearnabilityRatioInput { mode: string; label: string }
export interface LearnabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LearnabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LearnabilityRatioInput,
): LearnabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(learnabilityRatio({ name: "main", op: "configure", learnabilityfigures: [750, 1000, 610] })));
    lines.push(describe(learnabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(learnabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(learnabilityRatio({ name: "main", op: "configure", learnabilityfigures: [750, 1000, 610] })));
    lines.push(attempt("bad-op", () => learnabilityRatio({ name: "main", op: "peek" } as unknown as LearnabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => learnabilityRatio({ name: "main", op: "configure", learnabilityfigures: [750, 1000, 610] })));
    lines.push(attempt("query-before-configure", () => learnabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-learnabilityfigures", () => learnabilityRatio({ name: "other", op: "configure", learnabilityfigures: [] } as unknown as LearnabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => learnabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as LearnabilityRatioSpec)));
    lines.push(attempt("learnabilityfigures-on-query", () => learnabilityRatio({ name: "main", op: "query", learnabilityfigures: [750, 1000, 610], probe: 1 } as unknown as LearnabilityRatioSpec)));
    lines.push(attempt("secret-name", () => learnabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => learnabilityRatio({ name: "main", op: "status", password: "x" } as unknown as LearnabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => learnabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as LearnabilityRatioSpec)));
    lines.push(`clean ${describe(learnabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(learnabilityRatio({ name: "main", op: "configure", learnabilityfigures: [750, 1000, 610] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LearnabilityRatioSpec, LearnabilityRatioResult>("learnabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LearnabilityRatioSpec, LearnabilityRatioResult>("learnabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-learnabilityfigures", () =>
      trap<LearnabilityRatioSpec, LearnabilityRatioResult>("learnabilityRatio", { name: "other", op: "configure", learnabilityfigures: [] })));
    lines.push(`clean ${describe(learnabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(learnabilityRatio({ name: "main", op: "configure", learnabilityfigures: [750, 1000, 610] })));
    const g = gate({ question: "finish learnability-ratio?" });
    const status = learnabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
