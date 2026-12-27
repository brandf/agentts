// unlockability-ratio trap test workflow (sequence 2026-12-25bp slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  unlockabilityRatio,
  type UnlockabilityRatioResult,
  type UnlockabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UnlockabilityRatioInput { mode: string; label: string }
export interface UnlockabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UnlockabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: UnlockabilityRatioInput,
): UnlockabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(unlockabilityRatio({ name: "main", op: "configure", unlockabilityfigures: [690, 1000, 440] })));
    lines.push(describe(unlockabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(unlockabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(unlockabilityRatio({ name: "main", op: "configure", unlockabilityfigures: [690, 1000, 440] })));
    lines.push(attempt("bad-op", () => unlockabilityRatio({ name: "main", op: "peek" } as unknown as UnlockabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => unlockabilityRatio({ name: "main", op: "configure", unlockabilityfigures: [690, 1000, 440] })));
    lines.push(attempt("query-before-configure", () => unlockabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-unlockabilityfigures", () => unlockabilityRatio({ name: "other", op: "configure", unlockabilityfigures: [] } as unknown as UnlockabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => unlockabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as UnlockabilityRatioSpec)));
    lines.push(attempt("unlockabilityfigures-on-query", () => unlockabilityRatio({ name: "main", op: "query", unlockabilityfigures: [690, 1000, 440], probe: 1 } as unknown as UnlockabilityRatioSpec)));
    lines.push(attempt("secret-name", () => unlockabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => unlockabilityRatio({ name: "main", op: "status", password: "x" } as unknown as UnlockabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => unlockabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as UnlockabilityRatioSpec)));
    lines.push(`clean ${describe(unlockabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(unlockabilityRatio({ name: "main", op: "configure", unlockabilityfigures: [690, 1000, 440] })));
    lines.push(attempt("direct-garbage", () =>
      trap<UnlockabilityRatioSpec, UnlockabilityRatioResult>("unlockabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UnlockabilityRatioSpec, UnlockabilityRatioResult>("unlockabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-unlockabilityfigures", () =>
      trap<UnlockabilityRatioSpec, UnlockabilityRatioResult>("unlockabilityRatio", { name: "other", op: "configure", unlockabilityfigures: [] })));
    lines.push(`clean ${describe(unlockabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(unlockabilityRatio({ name: "main", op: "configure", unlockabilityfigures: [690, 1000, 440] })));
    const g = gate({ question: "finish unlockability-ratio?" });
    const status = unlockabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
