// grateability-ratio trap test workflow (sequence 2026-12-25di slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  grateabilityRatio,
  type GrateabilityRatioResult,
  type GrateabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GrateabilityRatioInput { mode: string; label: string }
export interface GrateabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GrateabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GrateabilityRatioInput,
): GrateabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(grateabilityRatio({ name: "main", op: "configure", grateabilityfigures: [640, 1000, 320] })));
    lines.push(describe(grateabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(grateabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(grateabilityRatio({ name: "main", op: "configure", grateabilityfigures: [640, 1000, 320] })));
    lines.push(attempt("bad-op", () => grateabilityRatio({ name: "main", op: "peek" } as unknown as GrateabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => grateabilityRatio({ name: "main", op: "configure", grateabilityfigures: [640, 1000, 320] })));
    lines.push(attempt("query-before-configure", () => grateabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-grateabilityfigures", () => grateabilityRatio({ name: "other", op: "configure", grateabilityfigures: [] } as unknown as GrateabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => grateabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as GrateabilityRatioSpec)));
    lines.push(attempt("grateabilityfigures-on-query", () => grateabilityRatio({ name: "main", op: "query", grateabilityfigures: [640, 1000, 320], probe: 1 } as unknown as GrateabilityRatioSpec)));
    lines.push(attempt("secret-name", () => grateabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => grateabilityRatio({ name: "main", op: "status", password: "x" } as unknown as GrateabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => grateabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as GrateabilityRatioSpec)));
    lines.push(`clean ${describe(grateabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(grateabilityRatio({ name: "main", op: "configure", grateabilityfigures: [640, 1000, 320] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GrateabilityRatioSpec, GrateabilityRatioResult>("grateabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GrateabilityRatioSpec, GrateabilityRatioResult>("grateabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-grateabilityfigures", () =>
      trap<GrateabilityRatioSpec, GrateabilityRatioResult>("grateabilityRatio", { name: "other", op: "configure", grateabilityfigures: [] })));
    lines.push(`clean ${describe(grateabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(grateabilityRatio({ name: "main", op: "configure", grateabilityfigures: [640, 1000, 320] })));
    const g = gate({ question: "finish grateability-ratio?" });
    const status = grateabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
