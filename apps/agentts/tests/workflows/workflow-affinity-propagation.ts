// affinity-propagation trap test workflow (PM
// 2026-12-24p slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  affinityPropagation,
  type AffinityPropagationResult,
  type AffinityPropagationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AffinityPropagationInput { mode: string; label: string }
export interface AffinityPropagationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AffinityPropagationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AffinityPropagationInput,
): AffinityPropagationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(affinityPropagation({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], preference: -10, damping: 0.5, iterations: 100 })));
    lines.push(describe(affinityPropagation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(affinityPropagation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(affinityPropagation({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], preference: -10, damping: 0.5, iterations: 100 })));
    lines.push(attempt("bad-op", () => affinityPropagation({ name: "main", op: "peek" } as unknown as AffinityPropagationSpec)));
    lines.push(attempt("reconfigure", () => affinityPropagation({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], preference: -10, damping: 0.5, iterations: 100 })));
    lines.push(attempt("query-before-configure", () => affinityPropagation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => affinityPropagation({ name: "other", op: "configure", points: [[0, 0], [1]], preference: -10, damping: 0.5, iterations: 100 } as unknown as AffinityPropagationSpec)));
    lines.push(attempt("bad-preference", () => affinityPropagation({ name: "other", op: "configure", points: [[0, 0], [5, 5]], preference: 2000000, damping: 0.5, iterations: 100 } as unknown as AffinityPropagationSpec)));
    lines.push(attempt("bad-probe", () => affinityPropagation({ name: "main", op: "query", probe: 0 } as unknown as AffinityPropagationSpec)));
    lines.push(attempt("points-on-query", () => affinityPropagation({ name: "main", op: "query", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], probe: 1 } as unknown as AffinityPropagationSpec)));
    lines.push(attempt("secret-name", () => affinityPropagation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => affinityPropagation({ name: "main", op: "status", password: "x" } as unknown as AffinityPropagationSpec)));
    lines.push(attempt("unknown-field", () => affinityPropagation({ name: "main", op: "status", retries: 3 } as unknown as AffinityPropagationSpec)));
    lines.push(`clean ${describe(affinityPropagation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(affinityPropagation({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], preference: -10, damping: 0.5, iterations: 100 })));
    lines.push(attempt("direct-garbage", () =>
      trap<AffinityPropagationSpec, AffinityPropagationResult>("affinityPropagation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AffinityPropagationSpec, AffinityPropagationResult>("affinityPropagation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<AffinityPropagationSpec, AffinityPropagationResult>("affinityPropagation", { name: "other", op: "configure", points: [[0, 0], [5, 5]], preference: -10, damping: 0.5, iterations: 0 })));
    lines.push(`clean ${describe(affinityPropagation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(affinityPropagation({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], preference: -10, damping: 0.5, iterations: 100 })));
    const g = gate({ question: "finish affinity-propagation?" });
    const status = affinityPropagation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
