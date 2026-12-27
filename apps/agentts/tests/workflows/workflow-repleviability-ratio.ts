// repleviability-ratio trap test workflow (sequence 2026-12-25cf slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  repleviabilityRatio,
  type RepleviabilityRatioResult,
  type RepleviabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RepleviabilityRatioInput { mode: string; label: string }
export interface RepleviabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RepleviabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RepleviabilityRatioInput,
): RepleviabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(repleviabilityRatio({ name: "main", op: "configure", repleviabilityfigures: [570, 1000, 240] })));
    lines.push(describe(repleviabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(repleviabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(repleviabilityRatio({ name: "main", op: "configure", repleviabilityfigures: [570, 1000, 240] })));
    lines.push(attempt("bad-op", () => repleviabilityRatio({ name: "main", op: "peek" } as unknown as RepleviabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => repleviabilityRatio({ name: "main", op: "configure", repleviabilityfigures: [570, 1000, 240] })));
    lines.push(attempt("query-before-configure", () => repleviabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-repleviabilityfigures", () => repleviabilityRatio({ name: "other", op: "configure", repleviabilityfigures: [] } as unknown as RepleviabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => repleviabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RepleviabilityRatioSpec)));
    lines.push(attempt("repleviabilityfigures-on-query", () => repleviabilityRatio({ name: "main", op: "query", repleviabilityfigures: [570, 1000, 240], probe: 1 } as unknown as RepleviabilityRatioSpec)));
    lines.push(attempt("secret-name", () => repleviabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => repleviabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RepleviabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => repleviabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RepleviabilityRatioSpec)));
    lines.push(`clean ${describe(repleviabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(repleviabilityRatio({ name: "main", op: "configure", repleviabilityfigures: [570, 1000, 240] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RepleviabilityRatioSpec, RepleviabilityRatioResult>("repleviabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RepleviabilityRatioSpec, RepleviabilityRatioResult>("repleviabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-repleviabilityfigures", () =>
      trap<RepleviabilityRatioSpec, RepleviabilityRatioResult>("repleviabilityRatio", { name: "other", op: "configure", repleviabilityfigures: [] })));
    lines.push(`clean ${describe(repleviabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(repleviabilityRatio({ name: "main", op: "configure", repleviabilityfigures: [570, 1000, 240] })));
    const g = gate({ question: "finish repleviability-ratio?" });
    const status = repleviabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
