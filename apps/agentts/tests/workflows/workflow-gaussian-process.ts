// gaussian-process trap test workflow (PM
// 2026-12-24p slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gaussianProcess,
  type GaussianProcessResult,
  type GaussianProcessSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GaussianProcessInput { mode: string; label: string }
export interface GaussianProcessOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GaussianProcessResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GaussianProcessInput,
): GaussianProcessOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gaussianProcess({ name: "main", op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0.5, 1.5], targets: [0.5, 1.5, 2.5], lengthScale: 1, noise: 0.01 })));
    lines.push(describe(gaussianProcess({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(gaussianProcess({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gaussianProcess({ name: "main", op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0.5, 1.5], targets: [0.5, 1.5, 2.5], lengthScale: 1, noise: 0.01 })));
    lines.push(attempt("bad-op", () => gaussianProcess({ name: "main", op: "peek" } as unknown as GaussianProcessSpec)));
    lines.push(attempt("reconfigure", () => gaussianProcess({ name: "main", op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0.5, 1.5], targets: [0.5, 1.5, 2.5], lengthScale: 1, noise: 0.01 })));
    lines.push(attempt("query-before-configure", () => gaussianProcess({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-xs", () => gaussianProcess({ name: "other", op: "configure", xs: [0], ys: [0, 1], targets: [0.5], lengthScale: 1, noise: 0.01 } as unknown as GaussianProcessSpec)));
    lines.push(attempt("bad-ys", () => gaussianProcess({ name: "other", op: "configure", xs: [0, 1], ys: [0, 1, 2], targets: [0.5], lengthScale: 1, noise: 0.01 } as unknown as GaussianProcessSpec)));
    lines.push(attempt("bad-probe", () => gaussianProcess({ name: "main", op: "query", probe: 0 } as unknown as GaussianProcessSpec)));
    lines.push(attempt("xs-on-query", () => gaussianProcess({ name: "main", op: "query", xs: [0, 1, 2, 3], probe: 1 } as unknown as GaussianProcessSpec)));
    lines.push(attempt("secret-name", () => gaussianProcess({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gaussianProcess({ name: "main", op: "status", password: "x" } as unknown as GaussianProcessSpec)));
    lines.push(attempt("unknown-field", () => gaussianProcess({ name: "main", op: "status", retries: 3 } as unknown as GaussianProcessSpec)));
    lines.push(`clean ${describe(gaussianProcess({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gaussianProcess({ name: "main", op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0.5, 1.5], targets: [0.5, 1.5, 2.5], lengthScale: 1, noise: 0.01 })));
    lines.push(attempt("direct-garbage", () =>
      trap<GaussianProcessSpec, GaussianProcessResult>("gaussianProcess", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GaussianProcessSpec, GaussianProcessResult>("gaussianProcess", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-noise", () =>
      trap<GaussianProcessSpec, GaussianProcessResult>("gaussianProcess", { name: "other", op: "configure", xs: [0, 1], ys: [0, 1], targets: [0.5], lengthScale: 1, noise: -1 })));
    lines.push(`clean ${describe(gaussianProcess({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gaussianProcess({ name: "main", op: "configure", xs: [0, 1, 2, 3], ys: [0, 1, 0.5, 1.5], targets: [0.5, 1.5, 2.5], lengthScale: 1, noise: 0.01 })));
    const g = gate({ question: "finish gaussian-process?" });
    const status = gaussianProcess({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
