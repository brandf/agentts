// optics-clustering trap test workflow (PM
// 2026-12-24q slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  opticsClustering,
  type OpticsClusteringResult,
  type OpticsClusteringSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OpticsClusteringInput { mode: string; label: string }
export interface OpticsClusteringOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OpticsClusteringResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: OpticsClusteringInput,
): OpticsClusteringOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(opticsClustering({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2], [20, 20]], epsilon: 1, minPoints: 3 })));
    lines.push(describe(opticsClustering({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(opticsClustering({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(opticsClustering({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2], [20, 20]], epsilon: 1, minPoints: 3 })));
    lines.push(attempt("bad-op", () => opticsClustering({ name: "main", op: "peek" } as unknown as OpticsClusteringSpec)));
    lines.push(attempt("reconfigure", () => opticsClustering({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2], [20, 20]], epsilon: 1, minPoints: 3 })));
    lines.push(attempt("query-before-configure", () => opticsClustering({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => opticsClustering({ name: "other", op: "configure", points: [[0, 0], [1]], epsilon: 1, minPoints: 3 } as unknown as OpticsClusteringSpec)));
    lines.push(attempt("bad-epsilon", () => opticsClustering({ name: "other", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2], [20, 20]], epsilon: 0, minPoints: 3 } as unknown as OpticsClusteringSpec)));
    lines.push(attempt("bad-probe", () => opticsClustering({ name: "main", op: "query", probe: 0 } as unknown as OpticsClusteringSpec)));
    lines.push(attempt("points-on-query", () => opticsClustering({ name: "main", op: "query", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2], [20, 20]], probe: 1 } as unknown as OpticsClusteringSpec)));
    lines.push(attempt("secret-name", () => opticsClustering({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => opticsClustering({ name: "main", op: "status", password: "x" } as unknown as OpticsClusteringSpec)));
    lines.push(attempt("unknown-field", () => opticsClustering({ name: "main", op: "status", retries: 3 } as unknown as OpticsClusteringSpec)));
    lines.push(`clean ${describe(opticsClustering({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(opticsClustering({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2], [20, 20]], epsilon: 1, minPoints: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<OpticsClusteringSpec, OpticsClusteringResult>("opticsClustering", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OpticsClusteringSpec, OpticsClusteringResult>("opticsClustering", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-minPoints", () =>
      trap<OpticsClusteringSpec, OpticsClusteringResult>("opticsClustering", { name: "other", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2], [20, 20]], epsilon: 1, minPoints: 1 })));
    lines.push(`clean ${describe(opticsClustering({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(opticsClustering({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2], [20, 20]], epsilon: 1, minPoints: 3 })));
    const g = gate({ question: "finish optics-clustering?" });
    const status = opticsClustering({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
