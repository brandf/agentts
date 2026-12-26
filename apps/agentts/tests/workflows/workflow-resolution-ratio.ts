// resolution-ratio trap test workflow (sequence 2026-12-25aw slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  resolutionRatio,
  type ResolutionRatioResult,
  type ResolutionRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ResolutionRatioInput { mode: string; label: string }
export interface ResolutionRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ResolutionRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ResolutionRatioInput,
): ResolutionRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(resolutionRatio({ name: "main", op: "configure", resolutionfigures: [820, 1000, 690] })));
    lines.push(describe(resolutionRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(resolutionRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(resolutionRatio({ name: "main", op: "configure", resolutionfigures: [820, 1000, 690] })));
    lines.push(attempt("bad-op", () => resolutionRatio({ name: "main", op: "peek" } as unknown as ResolutionRatioSpec)));
    lines.push(attempt("reconfigure", () => resolutionRatio({ name: "main", op: "configure", resolutionfigures: [820, 1000, 690] })));
    lines.push(attempt("query-before-configure", () => resolutionRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-resolutionfigures", () => resolutionRatio({ name: "other", op: "configure", resolutionfigures: [] } as unknown as ResolutionRatioSpec)));
    lines.push(attempt("bad-probe", () => resolutionRatio({ name: "main", op: "query", probe: 0 } as unknown as ResolutionRatioSpec)));
    lines.push(attempt("resolutionfigures-on-query", () => resolutionRatio({ name: "main", op: "query", resolutionfigures: [820, 1000, 690], probe: 1 } as unknown as ResolutionRatioSpec)));
    lines.push(attempt("secret-name", () => resolutionRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => resolutionRatio({ name: "main", op: "status", password: "x" } as unknown as ResolutionRatioSpec)));
    lines.push(attempt("unknown-field", () => resolutionRatio({ name: "main", op: "status", retries: 3 } as unknown as ResolutionRatioSpec)));
    lines.push(`clean ${describe(resolutionRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(resolutionRatio({ name: "main", op: "configure", resolutionfigures: [820, 1000, 690] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ResolutionRatioSpec, ResolutionRatioResult>("resolutionRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ResolutionRatioSpec, ResolutionRatioResult>("resolutionRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-resolutionfigures", () =>
      trap<ResolutionRatioSpec, ResolutionRatioResult>("resolutionRatio", { name: "other", op: "configure", resolutionfigures: [] })));
    lines.push(`clean ${describe(resolutionRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(resolutionRatio({ name: "main", op: "configure", resolutionfigures: [820, 1000, 690] })));
    const g = gate({ question: "finish resolution-ratio?" });
    const status = resolutionRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
