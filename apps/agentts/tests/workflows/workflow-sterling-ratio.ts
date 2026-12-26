// sterling-ratio trap test workflow (sequence 2026-12-25ab slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sterlingRatio,
  type SterlingRatioResult,
  type SterlingRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SterlingRatioInput { mode: string; label: string }
export interface SterlingRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SterlingRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SterlingRatioInput,
): SterlingRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sterlingRatio({ name: "main", op: "configure", annual: [0.21, 0.03, 0.25] })));
    lines.push(describe(sterlingRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sterlingRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sterlingRatio({ name: "main", op: "configure", annual: [0.21, 0.03, 0.25] })));
    lines.push(attempt("bad-op", () => sterlingRatio({ name: "main", op: "peek" } as unknown as SterlingRatioSpec)));
    lines.push(attempt("reconfigure", () => sterlingRatio({ name: "main", op: "configure", annual: [0.21, 0.03, 0.25] })));
    lines.push(attempt("query-before-configure", () => sterlingRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-annual", () => sterlingRatio({ name: "other", op: "configure", annual: [] } as unknown as SterlingRatioSpec)));
    lines.push(attempt("bad-probe", () => sterlingRatio({ name: "main", op: "query", probe: 0 } as unknown as SterlingRatioSpec)));
    lines.push(attempt("annual-on-query", () => sterlingRatio({ name: "main", op: "query", annual: [0.21, 0.03, 0.25], probe: 1 } as unknown as SterlingRatioSpec)));
    lines.push(attempt("secret-name", () => sterlingRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sterlingRatio({ name: "main", op: "status", password: "x" } as unknown as SterlingRatioSpec)));
    lines.push(attempt("unknown-field", () => sterlingRatio({ name: "main", op: "status", retries: 3 } as unknown as SterlingRatioSpec)));
    lines.push(`clean ${describe(sterlingRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sterlingRatio({ name: "main", op: "configure", annual: [0.21, 0.03, 0.25] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SterlingRatioSpec, SterlingRatioResult>("sterlingRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SterlingRatioSpec, SterlingRatioResult>("sterlingRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-annual", () =>
      trap<SterlingRatioSpec, SterlingRatioResult>("sterlingRatio", { name: "other", op: "configure", annual: [] })));
    lines.push(`clean ${describe(sterlingRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sterlingRatio({ name: "main", op: "configure", annual: [0.21, 0.03, 0.25] })));
    const g = gate({ question: "finish sterling-ratio?" });
    const status = sterlingRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
