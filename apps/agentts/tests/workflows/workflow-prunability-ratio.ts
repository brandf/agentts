// prunability-ratio trap test workflow (sequence 2026-12-25bw slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  prunabilityRatio,
  type PrunabilityRatioResult,
  type PrunabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PrunabilityRatioInput { mode: string; label: string }
export interface PrunabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PrunabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PrunabilityRatioInput,
): PrunabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(prunabilityRatio({ name: "main", op: "configure", prunabilityfigures: [580, 1000, 310] })));
    lines.push(describe(prunabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(prunabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(prunabilityRatio({ name: "main", op: "configure", prunabilityfigures: [580, 1000, 310] })));
    lines.push(attempt("bad-op", () => prunabilityRatio({ name: "main", op: "peek" } as unknown as PrunabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => prunabilityRatio({ name: "main", op: "configure", prunabilityfigures: [580, 1000, 310] })));
    lines.push(attempt("query-before-configure", () => prunabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-prunabilityfigures", () => prunabilityRatio({ name: "other", op: "configure", prunabilityfigures: [] } as unknown as PrunabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => prunabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PrunabilityRatioSpec)));
    lines.push(attempt("prunabilityfigures-on-query", () => prunabilityRatio({ name: "main", op: "query", prunabilityfigures: [580, 1000, 310], probe: 1 } as unknown as PrunabilityRatioSpec)));
    lines.push(attempt("secret-name", () => prunabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => prunabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PrunabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => prunabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PrunabilityRatioSpec)));
    lines.push(`clean ${describe(prunabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(prunabilityRatio({ name: "main", op: "configure", prunabilityfigures: [580, 1000, 310] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PrunabilityRatioSpec, PrunabilityRatioResult>("prunabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PrunabilityRatioSpec, PrunabilityRatioResult>("prunabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-prunabilityfigures", () =>
      trap<PrunabilityRatioSpec, PrunabilityRatioResult>("prunabilityRatio", { name: "other", op: "configure", prunabilityfigures: [] })));
    lines.push(`clean ${describe(prunabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(prunabilityRatio({ name: "main", op: "configure", prunabilityfigures: [580, 1000, 310] })));
    const g = gate({ question: "finish prunability-ratio?" });
    const status = prunabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
