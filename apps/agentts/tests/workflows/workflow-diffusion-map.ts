// diffusion-map trap test workflow (PM
// 2026-12-24q slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  diffusionMap,
  type DiffusionMapResult,
  type DiffusionMapSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DiffusionMapInput { mode: string; label: string }
export interface DiffusionMapOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DiffusionMapResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DiffusionMapInput,
): DiffusionMapOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(diffusionMap({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, dimensions: 2, steps: 1 })));
    lines.push(describe(diffusionMap({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(diffusionMap({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(diffusionMap({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, dimensions: 2, steps: 1 })));
    lines.push(attempt("bad-op", () => diffusionMap({ name: "main", op: "peek" } as unknown as DiffusionMapSpec)));
    lines.push(attempt("reconfigure", () => diffusionMap({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, dimensions: 2, steps: 1 })));
    lines.push(attempt("query-before-configure", () => diffusionMap({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => diffusionMap({ name: "other", op: "configure", points: [[0, 0], [1]], bandwidth: 1, dimensions: 2, steps: 1 } as unknown as DiffusionMapSpec)));
    lines.push(attempt("bad-bandwidth", () => diffusionMap({ name: "other", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 0, dimensions: 2, steps: 1 } as unknown as DiffusionMapSpec)));
    lines.push(attempt("bad-probe", () => diffusionMap({ name: "main", op: "query", probe: 0 } as unknown as DiffusionMapSpec)));
    lines.push(attempt("points-on-query", () => diffusionMap({ name: "main", op: "query", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], probe: 1 } as unknown as DiffusionMapSpec)));
    lines.push(attempt("secret-name", () => diffusionMap({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => diffusionMap({ name: "main", op: "status", password: "x" } as unknown as DiffusionMapSpec)));
    lines.push(attempt("unknown-field", () => diffusionMap({ name: "main", op: "status", retries: 3 } as unknown as DiffusionMapSpec)));
    lines.push(`clean ${describe(diffusionMap({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(diffusionMap({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, dimensions: 2, steps: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<DiffusionMapSpec, DiffusionMapResult>("diffusionMap", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DiffusionMapSpec, DiffusionMapResult>("diffusionMap", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-steps", () =>
      trap<DiffusionMapSpec, DiffusionMapResult>("diffusionMap", { name: "other", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, dimensions: 2, steps: 0 })));
    lines.push(`clean ${describe(diffusionMap({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(diffusionMap({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, dimensions: 2, steps: 1 })));
    const g = gate({ question: "finish diffusion-map?" });
    const status = diffusionMap({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
