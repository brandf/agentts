// braisability-ratio trap test workflow (sequence 2026-12-25dd slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  braisabilityRatio,
  type BraisabilityRatioResult,
  type BraisabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BraisabilityRatioInput { mode: string; label: string }
export interface BraisabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BraisabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BraisabilityRatioInput,
): BraisabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(braisabilityRatio({ name: "main", op: "configure", braisabilityfigures: [670, 1000, 290] })));
    lines.push(describe(braisabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(braisabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(braisabilityRatio({ name: "main", op: "configure", braisabilityfigures: [670, 1000, 290] })));
    lines.push(attempt("bad-op", () => braisabilityRatio({ name: "main", op: "peek" } as unknown as BraisabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => braisabilityRatio({ name: "main", op: "configure", braisabilityfigures: [670, 1000, 290] })));
    lines.push(attempt("query-before-configure", () => braisabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-braisabilityfigures", () => braisabilityRatio({ name: "other", op: "configure", braisabilityfigures: [] } as unknown as BraisabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => braisabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BraisabilityRatioSpec)));
    lines.push(attempt("braisabilityfigures-on-query", () => braisabilityRatio({ name: "main", op: "query", braisabilityfigures: [670, 1000, 290], probe: 1 } as unknown as BraisabilityRatioSpec)));
    lines.push(attempt("secret-name", () => braisabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => braisabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BraisabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => braisabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BraisabilityRatioSpec)));
    lines.push(`clean ${describe(braisabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(braisabilityRatio({ name: "main", op: "configure", braisabilityfigures: [670, 1000, 290] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BraisabilityRatioSpec, BraisabilityRatioResult>("braisabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BraisabilityRatioSpec, BraisabilityRatioResult>("braisabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-braisabilityfigures", () =>
      trap<BraisabilityRatioSpec, BraisabilityRatioResult>("braisabilityRatio", { name: "other", op: "configure", braisabilityfigures: [] })));
    lines.push(`clean ${describe(braisabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(braisabilityRatio({ name: "main", op: "configure", braisabilityfigures: [670, 1000, 290] })));
    const g = gate({ question: "finish braisability-ratio?" });
    const status = braisabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
