// kernel-ridge trap test workflow (PM 2026-12-24v slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kernelRidge,
  type KernelRidgeResult,
  type KernelRidgeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KernelRidgeInput { mode: string; label: string }
export interface KernelRidgeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KernelRidgeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KernelRidgeInput,
): KernelRidgeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kernelRidge({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4], targets: [1, 2, 2, 3, 5], lambda: 0.1, gamma: 0.5, queryX: 2.5 })));
    lines.push(describe(kernelRidge({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kernelRidge({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kernelRidge({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4], targets: [1, 2, 2, 3, 5], lambda: 0.1, gamma: 0.5, queryX: 2.5 })));
    lines.push(attempt("bad-op", () => kernelRidge({ name: "main", op: "peek" } as unknown as KernelRidgeSpec)));
    lines.push(attempt("reconfigure", () => kernelRidge({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4], targets: [1, 2, 2, 3, 5], lambda: 0.1, gamma: 0.5, queryX: 2.5 })));
    lines.push(attempt("query-before-configure", () => kernelRidge({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-inputs", () => kernelRidge({ name: "other", op: "configure", inputs: [0], targets: [1, 2, 2, 3, 5], lambda: 0.1, gamma: 0.5, queryX: 2.5 } as unknown as KernelRidgeSpec)));
    lines.push(attempt("bad-targets", () => kernelRidge({ name: "other", op: "configure", inputs: [0, 1, 2, 3, 4], targets: [1], lambda: 0.1, gamma: 0.5, queryX: 2.5 } as unknown as KernelRidgeSpec)));
    lines.push(attempt("bad-lambda", () => kernelRidge({ name: "other", op: "configure", inputs: [0, 1, 2, 3, 4], targets: [1, 2, 2, 3, 5], lambda: 0, gamma: 0.5, queryX: 2.5 } as unknown as KernelRidgeSpec)));
    lines.push(attempt("bad-gamma", () => kernelRidge({ name: "other", op: "configure", inputs: [0, 1, 2, 3, 4], targets: [1, 2, 2, 3, 5], lambda: 0.1, gamma: 0, queryX: 2.5 } as unknown as KernelRidgeSpec)));
    lines.push(attempt("bad-queryX", () => kernelRidge({ name: "other", op: "configure", inputs: [0, 1, 2, 3, 4], targets: [1, 2, 2, 3, 5], lambda: 0.1, gamma: 0.5, queryX: 2000 } as unknown as KernelRidgeSpec)));
    lines.push(attempt("bad-probe", () => kernelRidge({ name: "main", op: "query", probe: 0 } as unknown as KernelRidgeSpec)));
    lines.push(attempt("inputs-on-query", () => kernelRidge({ name: "main", op: "query", inputs: [0, 1, 2, 3, 4], probe: 1 } as unknown as KernelRidgeSpec)));
    lines.push(attempt("secret-name", () => kernelRidge({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kernelRidge({ name: "main", op: "status", password: "x" } as unknown as KernelRidgeSpec)));
    lines.push(attempt("unknown-field", () => kernelRidge({ name: "main", op: "status", retries: 3 } as unknown as KernelRidgeSpec)));
    lines.push(`clean ${describe(kernelRidge({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kernelRidge({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4], targets: [1, 2, 2, 3, 5], lambda: 0.1, gamma: 0.5, queryX: 2.5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<KernelRidgeSpec, KernelRidgeResult>("kernelRidge", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KernelRidgeSpec, KernelRidgeResult>("kernelRidge", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-queryX", () =>
      trap<KernelRidgeSpec, KernelRidgeResult>("kernelRidge", { name: "other", op: "configure", inputs: [0, 1, 2, 3, 4], targets: [1, 2, 2, 3, 5], lambda: 0.1, gamma: 0.5, queryX: 2000 })));
    lines.push(`clean ${describe(kernelRidge({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kernelRidge({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4], targets: [1, 2, 2, 3, 5], lambda: 0.1, gamma: 0.5, queryX: 2.5 })));
    const g = gate({ question: "finish kernel-ridge?" });
    const status = kernelRidge({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
