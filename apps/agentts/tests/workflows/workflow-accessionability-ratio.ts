// accessionability-ratio trap test workflow (sequence 2026-12-25cv slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  accessionabilityRatio,
  type AccessionabilityRatioResult,
  type AccessionabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AccessionabilityRatioInput { mode: string; label: string }
export interface AccessionabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AccessionabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AccessionabilityRatioInput,
): AccessionabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(accessionabilityRatio({ name: "main", op: "configure", accessionabilityfigures: [770, 1000, 480] })));
    lines.push(describe(accessionabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(accessionabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(accessionabilityRatio({ name: "main", op: "configure", accessionabilityfigures: [770, 1000, 480] })));
    lines.push(attempt("bad-op", () => accessionabilityRatio({ name: "main", op: "peek" } as unknown as AccessionabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => accessionabilityRatio({ name: "main", op: "configure", accessionabilityfigures: [770, 1000, 480] })));
    lines.push(attempt("query-before-configure", () => accessionabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-accessionabilityfigures", () => accessionabilityRatio({ name: "other", op: "configure", accessionabilityfigures: [] } as unknown as AccessionabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => accessionabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AccessionabilityRatioSpec)));
    lines.push(attempt("accessionabilityfigures-on-query", () => accessionabilityRatio({ name: "main", op: "query", accessionabilityfigures: [770, 1000, 480], probe: 1 } as unknown as AccessionabilityRatioSpec)));
    lines.push(attempt("secret-name", () => accessionabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => accessionabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AccessionabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => accessionabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AccessionabilityRatioSpec)));
    lines.push(`clean ${describe(accessionabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(accessionabilityRatio({ name: "main", op: "configure", accessionabilityfigures: [770, 1000, 480] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AccessionabilityRatioSpec, AccessionabilityRatioResult>("accessionabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AccessionabilityRatioSpec, AccessionabilityRatioResult>("accessionabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-accessionabilityfigures", () =>
      trap<AccessionabilityRatioSpec, AccessionabilityRatioResult>("accessionabilityRatio", { name: "other", op: "configure", accessionabilityfigures: [] })));
    lines.push(`clean ${describe(accessionabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(accessionabilityRatio({ name: "main", op: "configure", accessionabilityfigures: [770, 1000, 480] })));
    const g = gate({ question: "finish accessionability-ratio?" });
    const status = accessionabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
