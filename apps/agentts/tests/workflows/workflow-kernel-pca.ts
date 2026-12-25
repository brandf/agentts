// kernel-pca trap test workflow (PM
// 2026-12-24q slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kernelPca,
  type KernelPcaResult,
  type KernelPcaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KernelPcaInput { mode: string; label: string }
export interface KernelPcaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KernelPcaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KernelPcaInput,
): KernelPcaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kernelPca({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gamma: 0.1, dimensions: 2 })));
    lines.push(describe(kernelPca({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kernelPca({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kernelPca({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gamma: 0.1, dimensions: 2 })));
    lines.push(attempt("bad-op", () => kernelPca({ name: "main", op: "peek" } as unknown as KernelPcaSpec)));
    lines.push(attempt("reconfigure", () => kernelPca({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gamma: 0.1, dimensions: 2 })));
    lines.push(attempt("query-before-configure", () => kernelPca({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => kernelPca({ name: "other", op: "configure", points: [[0, 0], [1]], gamma: 0.1, dimensions: 2 } as unknown as KernelPcaSpec)));
    lines.push(attempt("bad-gamma", () => kernelPca({ name: "other", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gamma: 0, dimensions: 2 } as unknown as KernelPcaSpec)));
    lines.push(attempt("bad-probe", () => kernelPca({ name: "main", op: "query", probe: 0 } as unknown as KernelPcaSpec)));
    lines.push(attempt("points-on-query", () => kernelPca({ name: "main", op: "query", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], probe: 1 } as unknown as KernelPcaSpec)));
    lines.push(attempt("secret-name", () => kernelPca({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kernelPca({ name: "main", op: "status", password: "x" } as unknown as KernelPcaSpec)));
    lines.push(attempt("unknown-field", () => kernelPca({ name: "main", op: "status", retries: 3 } as unknown as KernelPcaSpec)));
    lines.push(`clean ${describe(kernelPca({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kernelPca({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gamma: 0.1, dimensions: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<KernelPcaSpec, KernelPcaResult>("kernelPca", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KernelPcaSpec, KernelPcaResult>("kernelPca", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dimensions", () =>
      trap<KernelPcaSpec, KernelPcaResult>("kernelPca", { name: "other", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gamma: 0.1, dimensions: 0 })));
    lines.push(`clean ${describe(kernelPca({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kernelPca({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], gamma: 0.1, dimensions: 2 })));
    const g = gate({ question: "finish kernel-pca?" });
    const status = kernelPca({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
