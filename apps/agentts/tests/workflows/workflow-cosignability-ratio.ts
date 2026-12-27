// cosignability-ratio trap test workflow (sequence 2026-12-25ch slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cosignabilityRatio,
  type CosignabilityRatioResult,
  type CosignabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CosignabilityRatioInput { mode: string; label: string }
export interface CosignabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CosignabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CosignabilityRatioInput,
): CosignabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cosignabilityRatio({ name: "main", op: "configure", cosignabilityfigures: [710, 1000, 380] })));
    lines.push(describe(cosignabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cosignabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cosignabilityRatio({ name: "main", op: "configure", cosignabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("bad-op", () => cosignabilityRatio({ name: "main", op: "peek" } as unknown as CosignabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => cosignabilityRatio({ name: "main", op: "configure", cosignabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => cosignabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cosignabilityfigures", () => cosignabilityRatio({ name: "other", op: "configure", cosignabilityfigures: [] } as unknown as CosignabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => cosignabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CosignabilityRatioSpec)));
    lines.push(attempt("cosignabilityfigures-on-query", () => cosignabilityRatio({ name: "main", op: "query", cosignabilityfigures: [710, 1000, 380], probe: 1 } as unknown as CosignabilityRatioSpec)));
    lines.push(attempt("secret-name", () => cosignabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cosignabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CosignabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => cosignabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CosignabilityRatioSpec)));
    lines.push(`clean ${describe(cosignabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cosignabilityRatio({ name: "main", op: "configure", cosignabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CosignabilityRatioSpec, CosignabilityRatioResult>("cosignabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CosignabilityRatioSpec, CosignabilityRatioResult>("cosignabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cosignabilityfigures", () =>
      trap<CosignabilityRatioSpec, CosignabilityRatioResult>("cosignabilityRatio", { name: "other", op: "configure", cosignabilityfigures: [] })));
    lines.push(`clean ${describe(cosignabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cosignabilityRatio({ name: "main", op: "configure", cosignabilityfigures: [710, 1000, 380] })));
    const g = gate({ question: "finish cosignability-ratio?" });
    const status = cosignabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
