// leviability-ratio trap test workflow (sequence 2026-12-25ce slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  leviabilityRatio,
  type LeviabilityRatioResult,
  type LeviabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LeviabilityRatioInput { mode: string; label: string }
export interface LeviabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LeviabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LeviabilityRatioInput,
): LeviabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(leviabilityRatio({ name: "main", op: "configure", leviabilityfigures: [750, 1000, 410] })));
    lines.push(describe(leviabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(leviabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(leviabilityRatio({ name: "main", op: "configure", leviabilityfigures: [750, 1000, 410] })));
    lines.push(attempt("bad-op", () => leviabilityRatio({ name: "main", op: "peek" } as unknown as LeviabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => leviabilityRatio({ name: "main", op: "configure", leviabilityfigures: [750, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => leviabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-leviabilityfigures", () => leviabilityRatio({ name: "other", op: "configure", leviabilityfigures: [] } as unknown as LeviabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => leviabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as LeviabilityRatioSpec)));
    lines.push(attempt("leviabilityfigures-on-query", () => leviabilityRatio({ name: "main", op: "query", leviabilityfigures: [750, 1000, 410], probe: 1 } as unknown as LeviabilityRatioSpec)));
    lines.push(attempt("secret-name", () => leviabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => leviabilityRatio({ name: "main", op: "status", password: "x" } as unknown as LeviabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => leviabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as LeviabilityRatioSpec)));
    lines.push(`clean ${describe(leviabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(leviabilityRatio({ name: "main", op: "configure", leviabilityfigures: [750, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LeviabilityRatioSpec, LeviabilityRatioResult>("leviabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LeviabilityRatioSpec, LeviabilityRatioResult>("leviabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-leviabilityfigures", () =>
      trap<LeviabilityRatioSpec, LeviabilityRatioResult>("leviabilityRatio", { name: "other", op: "configure", leviabilityfigures: [] })));
    lines.push(`clean ${describe(leviabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(leviabilityRatio({ name: "main", op: "configure", leviabilityfigures: [750, 1000, 410] })));
    const g = gate({ question: "finish leviability-ratio?" });
    const status = leviabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
