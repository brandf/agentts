// printability-ratio trap test workflow (sequence 2026-12-25bj slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  printabilityRatio,
  type PrintabilityRatioResult,
  type PrintabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PrintabilityRatioInput { mode: string; label: string }
export interface PrintabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PrintabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PrintabilityRatioInput,
): PrintabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(printabilityRatio({ name: "main", op: "configure", printabilityfigures: [920, 1000, 800] })));
    lines.push(describe(printabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(printabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(printabilityRatio({ name: "main", op: "configure", printabilityfigures: [920, 1000, 800] })));
    lines.push(attempt("bad-op", () => printabilityRatio({ name: "main", op: "peek" } as unknown as PrintabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => printabilityRatio({ name: "main", op: "configure", printabilityfigures: [920, 1000, 800] })));
    lines.push(attempt("query-before-configure", () => printabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-printabilityfigures", () => printabilityRatio({ name: "other", op: "configure", printabilityfigures: [] } as unknown as PrintabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => printabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PrintabilityRatioSpec)));
    lines.push(attempt("printabilityfigures-on-query", () => printabilityRatio({ name: "main", op: "query", printabilityfigures: [920, 1000, 800], probe: 1 } as unknown as PrintabilityRatioSpec)));
    lines.push(attempt("secret-name", () => printabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => printabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PrintabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => printabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PrintabilityRatioSpec)));
    lines.push(`clean ${describe(printabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(printabilityRatio({ name: "main", op: "configure", printabilityfigures: [920, 1000, 800] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PrintabilityRatioSpec, PrintabilityRatioResult>("printabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PrintabilityRatioSpec, PrintabilityRatioResult>("printabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-printabilityfigures", () =>
      trap<PrintabilityRatioSpec, PrintabilityRatioResult>("printabilityRatio", { name: "other", op: "configure", printabilityfigures: [] })));
    lines.push(`clean ${describe(printabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(printabilityRatio({ name: "main", op: "configure", printabilityfigures: [920, 1000, 800] })));
    const g = gate({ question: "finish printability-ratio?" });
    const status = printabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
