// warrantability-ratio trap test workflow (sequence 2026-12-25ch slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  warrantabilityRatio,
  type WarrantabilityRatioResult,
  type WarrantabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WarrantabilityRatioInput { mode: string; label: string }
export interface WarrantabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WarrantabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WarrantabilityRatioInput,
): WarrantabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(warrantabilityRatio({ name: "main", op: "configure", warrantabilityfigures: [840, 1000, 510] })));
    lines.push(describe(warrantabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(warrantabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(warrantabilityRatio({ name: "main", op: "configure", warrantabilityfigures: [840, 1000, 510] })));
    lines.push(attempt("bad-op", () => warrantabilityRatio({ name: "main", op: "peek" } as unknown as WarrantabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => warrantabilityRatio({ name: "main", op: "configure", warrantabilityfigures: [840, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => warrantabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-warrantabilityfigures", () => warrantabilityRatio({ name: "other", op: "configure", warrantabilityfigures: [] } as unknown as WarrantabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => warrantabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as WarrantabilityRatioSpec)));
    lines.push(attempt("warrantabilityfigures-on-query", () => warrantabilityRatio({ name: "main", op: "query", warrantabilityfigures: [840, 1000, 510], probe: 1 } as unknown as WarrantabilityRatioSpec)));
    lines.push(attempt("secret-name", () => warrantabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => warrantabilityRatio({ name: "main", op: "status", password: "x" } as unknown as WarrantabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => warrantabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as WarrantabilityRatioSpec)));
    lines.push(`clean ${describe(warrantabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(warrantabilityRatio({ name: "main", op: "configure", warrantabilityfigures: [840, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WarrantabilityRatioSpec, WarrantabilityRatioResult>("warrantabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WarrantabilityRatioSpec, WarrantabilityRatioResult>("warrantabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-warrantabilityfigures", () =>
      trap<WarrantabilityRatioSpec, WarrantabilityRatioResult>("warrantabilityRatio", { name: "other", op: "configure", warrantabilityfigures: [] })));
    lines.push(`clean ${describe(warrantabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(warrantabilityRatio({ name: "main", op: "configure", warrantabilityfigures: [840, 1000, 510] })));
    const g = gate({ question: "finish warrantability-ratio?" });
    const status = warrantabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
