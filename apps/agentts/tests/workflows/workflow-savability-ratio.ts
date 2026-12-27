// savability-ratio trap test workflow (sequence 2026-12-25bv slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  savabilityRatio,
  type SavabilityRatioResult,
  type SavabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SavabilityRatioInput { mode: string; label: string }
export interface SavabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SavabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SavabilityRatioInput,
): SavabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(savabilityRatio({ name: "main", op: "configure", savabilityfigures: [730, 1000, 410] })));
    lines.push(describe(savabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(savabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(savabilityRatio({ name: "main", op: "configure", savabilityfigures: [730, 1000, 410] })));
    lines.push(attempt("bad-op", () => savabilityRatio({ name: "main", op: "peek" } as unknown as SavabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => savabilityRatio({ name: "main", op: "configure", savabilityfigures: [730, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => savabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-savabilityfigures", () => savabilityRatio({ name: "other", op: "configure", savabilityfigures: [] } as unknown as SavabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => savabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SavabilityRatioSpec)));
    lines.push(attempt("savabilityfigures-on-query", () => savabilityRatio({ name: "main", op: "query", savabilityfigures: [730, 1000, 410], probe: 1 } as unknown as SavabilityRatioSpec)));
    lines.push(attempt("secret-name", () => savabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => savabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SavabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => savabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SavabilityRatioSpec)));
    lines.push(`clean ${describe(savabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(savabilityRatio({ name: "main", op: "configure", savabilityfigures: [730, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SavabilityRatioSpec, SavabilityRatioResult>("savabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SavabilityRatioSpec, SavabilityRatioResult>("savabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-savabilityfigures", () =>
      trap<SavabilityRatioSpec, SavabilityRatioResult>("savabilityRatio", { name: "other", op: "configure", savabilityfigures: [] })));
    lines.push(`clean ${describe(savabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(savabilityRatio({ name: "main", op: "configure", savabilityfigures: [730, 1000, 410] })));
    const g = gate({ question: "finish savability-ratio?" });
    const status = savabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
