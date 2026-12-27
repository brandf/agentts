// escrowability-ratio trap test workflow (sequence 2026-12-25cf slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  escrowabilityRatio,
  type EscrowabilityRatioResult,
  type EscrowabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EscrowabilityRatioInput { mode: string; label: string }
export interface EscrowabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EscrowabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EscrowabilityRatioInput,
): EscrowabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(escrowabilityRatio({ name: "main", op: "configure", escrowabilityfigures: [880, 1000, 540] })));
    lines.push(describe(escrowabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(escrowabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(escrowabilityRatio({ name: "main", op: "configure", escrowabilityfigures: [880, 1000, 540] })));
    lines.push(attempt("bad-op", () => escrowabilityRatio({ name: "main", op: "peek" } as unknown as EscrowabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => escrowabilityRatio({ name: "main", op: "configure", escrowabilityfigures: [880, 1000, 540] })));
    lines.push(attempt("query-before-configure", () => escrowabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-escrowabilityfigures", () => escrowabilityRatio({ name: "other", op: "configure", escrowabilityfigures: [] } as unknown as EscrowabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => escrowabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as EscrowabilityRatioSpec)));
    lines.push(attempt("escrowabilityfigures-on-query", () => escrowabilityRatio({ name: "main", op: "query", escrowabilityfigures: [880, 1000, 540], probe: 1 } as unknown as EscrowabilityRatioSpec)));
    lines.push(attempt("secret-name", () => escrowabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => escrowabilityRatio({ name: "main", op: "status", password: "x" } as unknown as EscrowabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => escrowabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as EscrowabilityRatioSpec)));
    lines.push(`clean ${describe(escrowabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(escrowabilityRatio({ name: "main", op: "configure", escrowabilityfigures: [880, 1000, 540] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EscrowabilityRatioSpec, EscrowabilityRatioResult>("escrowabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EscrowabilityRatioSpec, EscrowabilityRatioResult>("escrowabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-escrowabilityfigures", () =>
      trap<EscrowabilityRatioSpec, EscrowabilityRatioResult>("escrowabilityRatio", { name: "other", op: "configure", escrowabilityfigures: [] })));
    lines.push(`clean ${describe(escrowabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(escrowabilityRatio({ name: "main", op: "configure", escrowabilityfigures: [880, 1000, 540] })));
    const g = gate({ question: "finish escrowability-ratio?" });
    const status = escrowabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
