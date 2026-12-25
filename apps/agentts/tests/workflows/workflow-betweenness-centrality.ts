// betweenness-centrality trap test workflow (PM
// 2026-12-24n slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  betweennessCentrality,
  type BetweennessCentralityResult,
  type BetweennessCentralitySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BetweennessCentralityInput { mode: string; label: string }
export interface BetweennessCentralityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BetweennessCentralityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BetweennessCentralityInput,
): BetweennessCentralityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(betweennessCentrality({ name: "main", op: "configure", adjacency: [[0, 1, 0, 0, 0], [1, 0, 1, 0, 0], [0, 1, 0, 1, 0], [0, 0, 1, 0, 1], [0, 0, 0, 1, 0]], directed: 0 })));
    lines.push(describe(betweennessCentrality({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(betweennessCentrality({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(betweennessCentrality({ name: "main", op: "configure", adjacency: [[0, 1, 0, 0, 0], [1, 0, 1, 0, 0], [0, 1, 0, 1, 0], [0, 0, 1, 0, 1], [0, 0, 0, 1, 0]], directed: 0 })));
    lines.push(attempt("bad-op", () => betweennessCentrality({ name: "main", op: "peek" } as unknown as BetweennessCentralitySpec)));
    lines.push(attempt("reconfigure", () => betweennessCentrality({ name: "main", op: "configure", adjacency: [[0, 1, 0, 0, 0], [1, 0, 1, 0, 0], [0, 1, 0, 1, 0], [0, 0, 1, 0, 1], [0, 0, 0, 1, 0]], directed: 0 })));
    lines.push(attempt("query-before-configure", () => betweennessCentrality({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-adjacency", () => betweennessCentrality({ name: "other", op: "configure", adjacency: [[0, 2], [2, 0]], directed: 0 } as unknown as BetweennessCentralitySpec)));
    lines.push(attempt("bad-directed", () => betweennessCentrality({ name: "other", op: "configure", adjacency: [[0, 1], [1, 0]], directed: 2 } as unknown as BetweennessCentralitySpec)));
    lines.push(attempt("bad-probe", () => betweennessCentrality({ name: "main", op: "query", probe: 0 } as unknown as BetweennessCentralitySpec)));
    lines.push(attempt("adjacency-on-query", () => betweennessCentrality({ name: "main", op: "query", adjacency: [[0, 1], [1, 0]], probe: 1 } as unknown as BetweennessCentralitySpec)));
    lines.push(attempt("secret-name", () => betweennessCentrality({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => betweennessCentrality({ name: "main", op: "status", password: "x" } as unknown as BetweennessCentralitySpec)));
    lines.push(attempt("unknown-field", () => betweennessCentrality({ name: "main", op: "status", retries: 3 } as unknown as BetweennessCentralitySpec)));
    lines.push(`clean ${describe(betweennessCentrality({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(betweennessCentrality({ name: "main", op: "configure", adjacency: [[0, 1, 0, 0, 0], [1, 0, 1, 0, 0], [0, 1, 0, 1, 0], [0, 0, 1, 0, 1], [0, 0, 0, 1, 0]], directed: 0 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BetweennessCentralitySpec, BetweennessCentralityResult>("betweennessCentrality", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BetweennessCentralitySpec, BetweennessCentralityResult>("betweennessCentrality", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-directed", () =>
      trap<BetweennessCentralitySpec, BetweennessCentralityResult>("betweennessCentrality", { name: "other", op: "configure", adjacency: [[0, 1], [0, 0]], directed: 0 })));
    lines.push(`clean ${describe(betweennessCentrality({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(betweennessCentrality({ name: "main", op: "configure", adjacency: [[0, 1, 0, 0, 0], [1, 0, 1, 0, 0], [0, 1, 0, 1, 0], [0, 0, 1, 0, 1], [0, 0, 0, 1, 0]], directed: 0 })));
    const g = gate({ question: "finish betweenness-centrality?" });
    const status = betweennessCentrality({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
