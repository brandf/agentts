// sealability-ratio trap test workflow (sequence 2026-12-25dh slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sealabilityRatio,
  type SealabilityRatioResult,
  type SealabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SealabilityRatioInput { mode: string; label: string }
export interface SealabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SealabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SealabilityRatioInput,
): SealabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sealabilityRatio({ name: "main", op: "configure", sealabilityfigures: [880, 1000, 570] })));
    lines.push(describe(sealabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sealabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sealabilityRatio({ name: "main", op: "configure", sealabilityfigures: [880, 1000, 570] })));
    lines.push(attempt("bad-op", () => sealabilityRatio({ name: "main", op: "peek" } as unknown as SealabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => sealabilityRatio({ name: "main", op: "configure", sealabilityfigures: [880, 1000, 570] })));
    lines.push(attempt("query-before-configure", () => sealabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sealabilityfigures", () => sealabilityRatio({ name: "other", op: "configure", sealabilityfigures: [] } as unknown as SealabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => sealabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SealabilityRatioSpec)));
    lines.push(attempt("sealabilityfigures-on-query", () => sealabilityRatio({ name: "main", op: "query", sealabilityfigures: [880, 1000, 570], probe: 1 } as unknown as SealabilityRatioSpec)));
    lines.push(attempt("secret-name", () => sealabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sealabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SealabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => sealabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SealabilityRatioSpec)));
    lines.push(`clean ${describe(sealabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sealabilityRatio({ name: "main", op: "configure", sealabilityfigures: [880, 1000, 570] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SealabilityRatioSpec, SealabilityRatioResult>("sealabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SealabilityRatioSpec, SealabilityRatioResult>("sealabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sealabilityfigures", () =>
      trap<SealabilityRatioSpec, SealabilityRatioResult>("sealabilityRatio", { name: "other", op: "configure", sealabilityfigures: [] })));
    lines.push(`clean ${describe(sealabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sealabilityRatio({ name: "main", op: "configure", sealabilityfigures: [880, 1000, 570] })));
    const g = gate({ question: "finish sealability-ratio?" });
    const status = sealabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
