// crateability-ratio trap test workflow (sequence 2026-12-25da slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  crateabilityRatio,
  type CrateabilityRatioResult,
  type CrateabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CrateabilityRatioInput { mode: string; label: string }
export interface CrateabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CrateabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CrateabilityRatioInput,
): CrateabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(crateabilityRatio({ name: "main", op: "configure", crateabilityfigures: [590, 1000, 210] })));
    lines.push(describe(crateabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(crateabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(crateabilityRatio({ name: "main", op: "configure", crateabilityfigures: [590, 1000, 210] })));
    lines.push(attempt("bad-op", () => crateabilityRatio({ name: "main", op: "peek" } as unknown as CrateabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => crateabilityRatio({ name: "main", op: "configure", crateabilityfigures: [590, 1000, 210] })));
    lines.push(attempt("query-before-configure", () => crateabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-crateabilityfigures", () => crateabilityRatio({ name: "other", op: "configure", crateabilityfigures: [] } as unknown as CrateabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => crateabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CrateabilityRatioSpec)));
    lines.push(attempt("crateabilityfigures-on-query", () => crateabilityRatio({ name: "main", op: "query", crateabilityfigures: [590, 1000, 210], probe: 1 } as unknown as CrateabilityRatioSpec)));
    lines.push(attempt("secret-name", () => crateabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => crateabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CrateabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => crateabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CrateabilityRatioSpec)));
    lines.push(`clean ${describe(crateabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(crateabilityRatio({ name: "main", op: "configure", crateabilityfigures: [590, 1000, 210] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CrateabilityRatioSpec, CrateabilityRatioResult>("crateabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CrateabilityRatioSpec, CrateabilityRatioResult>("crateabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-crateabilityfigures", () =>
      trap<CrateabilityRatioSpec, CrateabilityRatioResult>("crateabilityRatio", { name: "other", op: "configure", crateabilityfigures: [] })));
    lines.push(`clean ${describe(crateabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(crateabilityRatio({ name: "main", op: "configure", crateabilityfigures: [590, 1000, 210] })));
    const g = gate({ question: "finish crateability-ratio?" });
    const status = crateabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
