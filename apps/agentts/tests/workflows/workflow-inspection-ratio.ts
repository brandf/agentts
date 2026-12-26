// inspection-ratio trap test workflow (sequence 2026-12-25av slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  inspectionRatio,
  type InspectionRatioResult,
  type InspectionRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InspectionRatioInput { mode: string; label: string }
export interface InspectionRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InspectionRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InspectionRatioInput,
): InspectionRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(inspectionRatio({ name: "main", op: "configure", inspectionfigures: [480, 1000, 350] })));
    lines.push(describe(inspectionRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(inspectionRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(inspectionRatio({ name: "main", op: "configure", inspectionfigures: [480, 1000, 350] })));
    lines.push(attempt("bad-op", () => inspectionRatio({ name: "main", op: "peek" } as unknown as InspectionRatioSpec)));
    lines.push(attempt("reconfigure", () => inspectionRatio({ name: "main", op: "configure", inspectionfigures: [480, 1000, 350] })));
    lines.push(attempt("query-before-configure", () => inspectionRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-inspectionfigures", () => inspectionRatio({ name: "other", op: "configure", inspectionfigures: [] } as unknown as InspectionRatioSpec)));
    lines.push(attempt("bad-probe", () => inspectionRatio({ name: "main", op: "query", probe: 0 } as unknown as InspectionRatioSpec)));
    lines.push(attempt("inspectionfigures-on-query", () => inspectionRatio({ name: "main", op: "query", inspectionfigures: [480, 1000, 350], probe: 1 } as unknown as InspectionRatioSpec)));
    lines.push(attempt("secret-name", () => inspectionRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => inspectionRatio({ name: "main", op: "status", password: "x" } as unknown as InspectionRatioSpec)));
    lines.push(attempt("unknown-field", () => inspectionRatio({ name: "main", op: "status", retries: 3 } as unknown as InspectionRatioSpec)));
    lines.push(`clean ${describe(inspectionRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(inspectionRatio({ name: "main", op: "configure", inspectionfigures: [480, 1000, 350] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InspectionRatioSpec, InspectionRatioResult>("inspectionRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InspectionRatioSpec, InspectionRatioResult>("inspectionRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-inspectionfigures", () =>
      trap<InspectionRatioSpec, InspectionRatioResult>("inspectionRatio", { name: "other", op: "configure", inspectionfigures: [] })));
    lines.push(`clean ${describe(inspectionRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(inspectionRatio({ name: "main", op: "configure", inspectionfigures: [480, 1000, 350] })));
    const g = gate({ question: "finish inspection-ratio?" });
    const status = inspectionRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
