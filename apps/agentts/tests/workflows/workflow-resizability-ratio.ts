// resizability-ratio trap test workflow (sequence 2026-12-25bm slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  resizabilityRatio,
  type ResizabilityRatioResult,
  type ResizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ResizabilityRatioInput { mode: string; label: string }
export interface ResizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ResizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ResizabilityRatioInput,
): ResizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(resizabilityRatio({ name: "main", op: "configure", resizabilityfigures: [640, 1000, 380] })));
    lines.push(describe(resizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(resizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(resizabilityRatio({ name: "main", op: "configure", resizabilityfigures: [640, 1000, 380] })));
    lines.push(attempt("bad-op", () => resizabilityRatio({ name: "main", op: "peek" } as unknown as ResizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => resizabilityRatio({ name: "main", op: "configure", resizabilityfigures: [640, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => resizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-resizabilityfigures", () => resizabilityRatio({ name: "other", op: "configure", resizabilityfigures: [] } as unknown as ResizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => resizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ResizabilityRatioSpec)));
    lines.push(attempt("resizabilityfigures-on-query", () => resizabilityRatio({ name: "main", op: "query", resizabilityfigures: [640, 1000, 380], probe: 1 } as unknown as ResizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => resizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => resizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ResizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => resizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ResizabilityRatioSpec)));
    lines.push(`clean ${describe(resizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(resizabilityRatio({ name: "main", op: "configure", resizabilityfigures: [640, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ResizabilityRatioSpec, ResizabilityRatioResult>("resizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ResizabilityRatioSpec, ResizabilityRatioResult>("resizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-resizabilityfigures", () =>
      trap<ResizabilityRatioSpec, ResizabilityRatioResult>("resizabilityRatio", { name: "other", op: "configure", resizabilityfigures: [] })));
    lines.push(`clean ${describe(resizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(resizabilityRatio({ name: "main", op: "configure", resizabilityfigures: [640, 1000, 380] })));
    const g = gate({ question: "finish resizability-ratio?" });
    const status = resizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
