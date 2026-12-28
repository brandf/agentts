// palletizability-ratio trap test workflow (sequence 2026-12-25da slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  palletizabilityRatio,
  type PalletizabilityRatioResult,
  type PalletizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PalletizabilityRatioInput { mode: string; label: string }
export interface PalletizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PalletizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PalletizabilityRatioInput,
): PalletizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(palletizabilityRatio({ name: "main", op: "configure", palletizabilityfigures: [680, 1000, 300] })));
    lines.push(describe(palletizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(palletizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(palletizabilityRatio({ name: "main", op: "configure", palletizabilityfigures: [680, 1000, 300] })));
    lines.push(attempt("bad-op", () => palletizabilityRatio({ name: "main", op: "peek" } as unknown as PalletizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => palletizabilityRatio({ name: "main", op: "configure", palletizabilityfigures: [680, 1000, 300] })));
    lines.push(attempt("query-before-configure", () => palletizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-palletizabilityfigures", () => palletizabilityRatio({ name: "other", op: "configure", palletizabilityfigures: [] } as unknown as PalletizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => palletizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PalletizabilityRatioSpec)));
    lines.push(attempt("palletizabilityfigures-on-query", () => palletizabilityRatio({ name: "main", op: "query", palletizabilityfigures: [680, 1000, 300], probe: 1 } as unknown as PalletizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => palletizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => palletizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PalletizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => palletizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PalletizabilityRatioSpec)));
    lines.push(`clean ${describe(palletizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(palletizabilityRatio({ name: "main", op: "configure", palletizabilityfigures: [680, 1000, 300] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PalletizabilityRatioSpec, PalletizabilityRatioResult>("palletizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PalletizabilityRatioSpec, PalletizabilityRatioResult>("palletizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-palletizabilityfigures", () =>
      trap<PalletizabilityRatioSpec, PalletizabilityRatioResult>("palletizabilityRatio", { name: "other", op: "configure", palletizabilityfigures: [] })));
    lines.push(`clean ${describe(palletizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(palletizabilityRatio({ name: "main", op: "configure", palletizabilityfigures: [680, 1000, 300] })));
    const g = gate({ question: "finish palletizability-ratio?" });
    const status = palletizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
