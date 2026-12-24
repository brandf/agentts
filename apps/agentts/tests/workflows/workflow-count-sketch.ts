// count-sketch trap test workflow (PM
// 2026-12-24g slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  countSketch,
  type CountSketchResult,
  type CountSketchSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CountSketchInput { mode: string; label: string }
export interface CountSketchOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CountSketchResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CountSketchInput,
): CountSketchOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(countSketch({ name: "main", op: "configure", width: 8, depth: 3, events: ["alpha", "beta", "alpha", "gamma", "alpha", "beta", "delta", "alpha", "epsilon", "beta"] })));
    lines.push(describe(countSketch({ name: "main", op: "query", item: "alpha" })));
    lines.push(describe(countSketch({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(countSketch({ name: "main", op: "configure", width: 8, depth: 3, events: ["alpha", "beta", "alpha", "gamma", "alpha", "beta", "delta", "alpha", "epsilon", "beta"] })));
    lines.push(attempt("bad-op", () => countSketch({ name: "main", op: "peek" } as unknown as CountSketchSpec)));
    lines.push(attempt("reconfigure", () => countSketch({ name: "main", op: "configure", width: 8, depth: 3, events: ["alpha", "beta", "alpha", "gamma", "alpha", "beta", "delta", "alpha", "epsilon", "beta"] })));
    lines.push(attempt("query-before-configure", () => countSketch({ name: "fresh", op: "query", item: "alpha" })));
    lines.push(attempt("bad-width", () => countSketch({ name: "other", op: "configure", width: 1, depth: 3, events: ["alpha"] })));
    lines.push(attempt("bad-depth", () => countSketch({ name: "other", op: "configure", width: 8, depth: 0, events: ["alpha"] })));
    lines.push(attempt("bad-events", () => countSketch({ name: "other", op: "configure", width: 8, depth: 3, events: ["Alpha"] })));
    lines.push(attempt("bad-item", () => countSketch({ name: "main", op: "query", item: "Alpha!" })));
    lines.push(attempt("width-on-query", () => countSketch({ name: "main", op: "query", width: 8, item: "alpha" })));
    lines.push(attempt("secret-name", () => countSketch({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => countSketch({ name: "main", op: "status", password: "x" } as unknown as CountSketchSpec)));
    lines.push(attempt("unknown-field", () => countSketch({ name: "main", op: "status", retries: 3 } as unknown as CountSketchSpec)));
    lines.push(`clean ${describe(countSketch({ name: "main", op: "query", item: "alpha" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(countSketch({ name: "main", op: "configure", width: 8, depth: 3, events: ["alpha", "beta", "alpha", "gamma", "alpha", "beta", "delta", "alpha", "epsilon", "beta"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CountSketchSpec, CountSketchResult>("countSketch", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CountSketchSpec, CountSketchResult>("countSketch", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-width", () =>
      trap<CountSketchSpec, CountSketchResult>("countSketch", { name: "other", op: "configure", width: 1, depth: 3, events: ["alpha"] })));
    lines.push(`clean ${describe(countSketch({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(countSketch({ name: "main", op: "configure", width: 8, depth: 3, events: ["alpha", "beta", "alpha", "gamma", "alpha", "beta", "delta", "alpha", "epsilon", "beta"] })));
    const g = gate({ question: "finish count-sketch?" });
    const status = countSketch({ name: "main", op: "query", item: "alpha" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
