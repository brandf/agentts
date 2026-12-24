// fourier-transform trap test workflow (PM
// 2026-12-23v slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  fourierTransform,
  type FourierTransformResult,
  type FourierTransformSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FourierTransformInput { mode: string; label: string }
export interface FourierTransformOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FourierTransformResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:transforms=${r.transforms.join(";") || "-"}`;
}

export default function run(
  input: FourierTransformInput,
): FourierTransformOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fourierTransform({ name: "metric", op: "configure", series: [1, 1, 0, 0] })));
    lines.push(describe(fourierTransform({ name: "metric", op: "transform" })));
    lines.push(describe(fourierTransform({ name: "metric", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fourierTransform({ name: "metric", op: "configure", series: [1, 1, 0, 0] })));
    lines.push(attempt("bad-op", () => fourierTransform({ name: "metric", op: "peek" } as unknown as FourierTransformSpec)));
    lines.push(attempt("reconfigure", () => fourierTransform({ name: "metric", op: "configure", series: [1, 2] })));
    lines.push(attempt("transform-before-configure", () => fourierTransform({ name: "fresh", op: "transform" })));
    lines.push(attempt("empty-series", () => fourierTransform({ name: "other", op: "configure", series: [] })));
    lines.push(attempt("bad-series", () => fourierTransform({ name: "other", op: "configure", series: ["x"] } as unknown as FourierTransformSpec)));
    lines.push(attempt("series-on-transform", () => fourierTransform({ name: "metric", op: "transform", series: [1] })));
    lines.push(attempt("secret-name", () => fourierTransform({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => fourierTransform({ name: "metric", op: "status", password: "x" } as unknown as FourierTransformSpec)));
    lines.push(attempt("unknown-field", () => fourierTransform({ name: "metric", op: "status", retries: 3 } as unknown as FourierTransformSpec)));
    lines.push(`clean ${describe(fourierTransform({ name: "metric", op: "transform" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fourierTransform({ name: "metric", op: "configure", series: [1, 1, 0, 0] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FourierTransformSpec, FourierTransformResult>("fourierTransform", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FourierTransformSpec, FourierTransformResult>("fourierTransform", { name: "metric", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-series", () =>
      trap<FourierTransformSpec, FourierTransformResult>("fourierTransform", { name: "other", op: "configure", series: "many" })));
    lines.push(`clean ${describe(fourierTransform({ name: "metric", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fourierTransform({ name: "metric", op: "configure", series: [1, 1, 0, 0] })));
    const g = gate({ question: "finish fourier-transform?" });
    const status = fourierTransform({ name: "metric", op: "transform" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
