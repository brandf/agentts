// gaussian-mixture trap test workflow (PM
// 2026-12-24n slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gaussianMixture,
  type GaussianMixtureResult,
  type GaussianMixtureSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GaussianMixtureInput { mode: string; label: string }
export interface GaussianMixtureOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GaussianMixtureResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GaussianMixtureInput,
): GaussianMixtureOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gaussianMixture({ name: "main", op: "configure", values: [-2, -1.8, -2.2, 2, 2.2, 1.8], means: [-1, 1], iterations: 20 })));
    lines.push(describe(gaussianMixture({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(gaussianMixture({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gaussianMixture({ name: "main", op: "configure", values: [-2, -1.8, -2.2, 2, 2.2, 1.8], means: [-1, 1], iterations: 20 })));
    lines.push(attempt("bad-op", () => gaussianMixture({ name: "main", op: "peek" } as unknown as GaussianMixtureSpec)));
    lines.push(attempt("reconfigure", () => gaussianMixture({ name: "main", op: "configure", values: [-2, -1.8, -2.2, 2, 2.2, 1.8], means: [-1, 1], iterations: 20 })));
    lines.push(attempt("query-before-configure", () => gaussianMixture({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-values", () => gaussianMixture({ name: "other", op: "configure", values: [0, "x", 1, 2], means: [0, 1], iterations: 5 } as unknown as GaussianMixtureSpec)));
    lines.push(attempt("bad-means", () => gaussianMixture({ name: "other", op: "configure", values: [0, 1, 2, 3], means: [1, 1], iterations: 5 } as unknown as GaussianMixtureSpec)));
    lines.push(attempt("bad-probe", () => gaussianMixture({ name: "main", op: "query", probe: 0 } as unknown as GaussianMixtureSpec)));
    lines.push(attempt("values-on-query", () => gaussianMixture({ name: "main", op: "query", values: [0, 1, 2, 3], probe: 1 } as unknown as GaussianMixtureSpec)));
    lines.push(attempt("secret-name", () => gaussianMixture({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gaussianMixture({ name: "main", op: "status", password: "x" } as unknown as GaussianMixtureSpec)));
    lines.push(attempt("unknown-field", () => gaussianMixture({ name: "main", op: "status", retries: 3 } as unknown as GaussianMixtureSpec)));
    lines.push(`clean ${describe(gaussianMixture({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gaussianMixture({ name: "main", op: "configure", values: [-2, -1.8, -2.2, 2, 2.2, 1.8], means: [-1, 1], iterations: 20 })));
    lines.push(attempt("direct-garbage", () =>
      trap<GaussianMixtureSpec, GaussianMixtureResult>("gaussianMixture", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GaussianMixtureSpec, GaussianMixtureResult>("gaussianMixture", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<GaussianMixtureSpec, GaussianMixtureResult>("gaussianMixture", { name: "other", op: "configure", values: [0, 1, 2, 3], means: [0, 2], iterations: 0 })));
    lines.push(`clean ${describe(gaussianMixture({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gaussianMixture({ name: "main", op: "configure", values: [-2, -1.8, -2.2, 2, 2.2, 1.8], means: [-1, 1], iterations: 20 })));
    const g = gate({ question: "finish gaussian-mixture?" });
    const status = gaussianMixture({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
