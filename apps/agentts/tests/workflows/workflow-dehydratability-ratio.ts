// dehydratability-ratio trap test workflow (sequence 2026-12-25dg slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dehydratabilityRatio,
  type DehydratabilityRatioResult,
  type DehydratabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DehydratabilityRatioInput { mode: string; label: string }
export interface DehydratabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DehydratabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DehydratabilityRatioInput,
): DehydratabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dehydratabilityRatio({ name: "main", op: "configure", dehydratabilityfigures: [710, 1000, 380] })));
    lines.push(describe(dehydratabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(dehydratabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dehydratabilityRatio({ name: "main", op: "configure", dehydratabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("bad-op", () => dehydratabilityRatio({ name: "main", op: "peek" } as unknown as DehydratabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => dehydratabilityRatio({ name: "main", op: "configure", dehydratabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => dehydratabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-dehydratabilityfigures", () => dehydratabilityRatio({ name: "other", op: "configure", dehydratabilityfigures: [] } as unknown as DehydratabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => dehydratabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DehydratabilityRatioSpec)));
    lines.push(attempt("dehydratabilityfigures-on-query", () => dehydratabilityRatio({ name: "main", op: "query", dehydratabilityfigures: [710, 1000, 380], probe: 1 } as unknown as DehydratabilityRatioSpec)));
    lines.push(attempt("secret-name", () => dehydratabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dehydratabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DehydratabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => dehydratabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DehydratabilityRatioSpec)));
    lines.push(`clean ${describe(dehydratabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dehydratabilityRatio({ name: "main", op: "configure", dehydratabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DehydratabilityRatioSpec, DehydratabilityRatioResult>("dehydratabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DehydratabilityRatioSpec, DehydratabilityRatioResult>("dehydratabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dehydratabilityfigures", () =>
      trap<DehydratabilityRatioSpec, DehydratabilityRatioResult>("dehydratabilityRatio", { name: "other", op: "configure", dehydratabilityfigures: [] })));
    lines.push(`clean ${describe(dehydratabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dehydratabilityRatio({ name: "main", op: "configure", dehydratabilityfigures: [710, 1000, 380] })));
    const g = gate({ question: "finish dehydratability-ratio?" });
    const status = dehydratabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
