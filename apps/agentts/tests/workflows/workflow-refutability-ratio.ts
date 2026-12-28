// refutability-ratio trap test workflow (sequence 2026-12-25co slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  refutabilityRatio,
  type RefutabilityRatioResult,
  type RefutabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RefutabilityRatioInput { mode: string; label: string }
export interface RefutabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RefutabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RefutabilityRatioInput,
): RefutabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(refutabilityRatio({ name: "main", op: "configure", refutabilityfigures: [580, 1000, 290] })));
    lines.push(describe(refutabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(refutabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(refutabilityRatio({ name: "main", op: "configure", refutabilityfigures: [580, 1000, 290] })));
    lines.push(attempt("bad-op", () => refutabilityRatio({ name: "main", op: "peek" } as unknown as RefutabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => refutabilityRatio({ name: "main", op: "configure", refutabilityfigures: [580, 1000, 290] })));
    lines.push(attempt("query-before-configure", () => refutabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-refutabilityfigures", () => refutabilityRatio({ name: "other", op: "configure", refutabilityfigures: [] } as unknown as RefutabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => refutabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RefutabilityRatioSpec)));
    lines.push(attempt("refutabilityfigures-on-query", () => refutabilityRatio({ name: "main", op: "query", refutabilityfigures: [580, 1000, 290], probe: 1 } as unknown as RefutabilityRatioSpec)));
    lines.push(attempt("secret-name", () => refutabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => refutabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RefutabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => refutabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RefutabilityRatioSpec)));
    lines.push(`clean ${describe(refutabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(refutabilityRatio({ name: "main", op: "configure", refutabilityfigures: [580, 1000, 290] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RefutabilityRatioSpec, RefutabilityRatioResult>("refutabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RefutabilityRatioSpec, RefutabilityRatioResult>("refutabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-refutabilityfigures", () =>
      trap<RefutabilityRatioSpec, RefutabilityRatioResult>("refutabilityRatio", { name: "other", op: "configure", refutabilityfigures: [] })));
    lines.push(`clean ${describe(refutabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(refutabilityRatio({ name: "main", op: "configure", refutabilityfigures: [580, 1000, 290] })));
    const g = gate({ question: "finish refutability-ratio?" });
    const status = refutabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
