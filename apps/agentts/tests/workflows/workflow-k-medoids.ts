// k-medoids trap test workflow (PM
// 2026-12-24p slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kMedoids,
  type KMedoidsResult,
  type KMedoidsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KMedoidsInput { mode: string; label: string }
export interface KMedoidsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KMedoidsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KMedoidsInput,
): KMedoidsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kMedoids({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], clusters: 2, iterations: 20 })));
    lines.push(describe(kMedoids({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kMedoids({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kMedoids({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], clusters: 2, iterations: 20 })));
    lines.push(attempt("bad-op", () => kMedoids({ name: "main", op: "peek" } as unknown as KMedoidsSpec)));
    lines.push(attempt("reconfigure", () => kMedoids({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], clusters: 2, iterations: 20 })));
    lines.push(attempt("query-before-configure", () => kMedoids({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => kMedoids({ name: "other", op: "configure", points: [[0, 0], [1]], clusters: 2, iterations: 20 } as unknown as KMedoidsSpec)));
    lines.push(attempt("bad-clusters", () => kMedoids({ name: "other", op: "configure", points: [[0, 0], [5, 5]], clusters: 3, iterations: 20 } as unknown as KMedoidsSpec)));
    lines.push(attempt("bad-probe", () => kMedoids({ name: "main", op: "query", probe: 0 } as unknown as KMedoidsSpec)));
    lines.push(attempt("points-on-query", () => kMedoids({ name: "main", op: "query", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], probe: 1 } as unknown as KMedoidsSpec)));
    lines.push(attempt("secret-name", () => kMedoids({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kMedoids({ name: "main", op: "status", password: "x" } as unknown as KMedoidsSpec)));
    lines.push(attempt("unknown-field", () => kMedoids({ name: "main", op: "status", retries: 3 } as unknown as KMedoidsSpec)));
    lines.push(`clean ${describe(kMedoids({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kMedoids({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], clusters: 2, iterations: 20 })));
    lines.push(attempt("direct-garbage", () =>
      trap<KMedoidsSpec, KMedoidsResult>("kMedoids", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KMedoidsSpec, KMedoidsResult>("kMedoids", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<KMedoidsSpec, KMedoidsResult>("kMedoids", { name: "other", op: "configure", points: [[0, 0], [5, 5]], clusters: 2, iterations: 0 })));
    lines.push(`clean ${describe(kMedoids({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kMedoids({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], clusters: 2, iterations: 20 })));
    const g = gate({ question: "finish k-medoids?" });
    const status = kMedoids({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
