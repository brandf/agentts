// bipartite-matching trap test workflow (PM
// 2026-12-23q slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bipartiteMatching,
  type BipartiteMatchingResult,
  type BipartiteMatchingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BipartiteMatchingInput { mode: string; label: string }
export interface BipartiteMatchingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BipartiteMatchingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(";") || "-"}:matchings=${r.matchings.join(";") || "-"}`;
}

export default function run(
  input: BipartiteMatchingInput,
): BipartiteMatchingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l1", right: "r1" })));
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l1", right: "r2" })));
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l2", right: "r1" })));
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l3", right: "r3" })));
    lines.push(describe(bipartiteMatching({ name: "assign", op: "match" })));
    lines.push(describe(bipartiteMatching({ name: "assign", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l1", right: "r1" })));
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l1", right: "r2" })));
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l2", right: "r1" })));
    lines.push(attempt("bad-op", () => bipartiteMatching({ name: "assign", op: "peek" } as unknown as BipartiteMatchingSpec)));
    lines.push(attempt("duplicate-edge", () => bipartiteMatching({ name: "assign", op: "add-edge", left: "l1", right: "r1" })));
    lines.push(attempt("match-empty", () => bipartiteMatching({ name: "fresh", op: "match" })));
    lines.push(attempt("left-on-match", () => bipartiteMatching({ name: "assign", op: "match", left: "l1" })));
    lines.push(attempt("bad-left", () => bipartiteMatching({ name: "assign", op: "add-edge", left: "1bad", right: "r9" })));
    lines.push(attempt("secret-name", () => bipartiteMatching({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bipartiteMatching({ name: "assign", op: "status", password: "x" } as unknown as BipartiteMatchingSpec)));
    lines.push(attempt("unknown-field", () => bipartiteMatching({ name: "assign", op: "status", retries: 3 } as unknown as BipartiteMatchingSpec)));
    lines.push(`clean ${describe(bipartiteMatching({ name: "assign", op: "match" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l1", right: "r1" })));
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l1", right: "r2" })));
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l2", right: "r1" })));
    lines.push(attempt("direct-garbage", () =>
      trap<BipartiteMatchingSpec, BipartiteMatchingResult>("bipartiteMatching", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BipartiteMatchingSpec, BipartiteMatchingResult>("bipartiteMatching", { name: "assign", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-left-garbage", () =>
      trap<BipartiteMatchingSpec, BipartiteMatchingResult>("bipartiteMatching", { name: "assign", op: "add-edge", left: 42, right: "r9" })));
    lines.push(`clean ${describe(bipartiteMatching({ name: "assign", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l1", right: "r1" })));
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l1", right: "r2" })));
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l2", right: "r1" })));
    lines.push(describe(bipartiteMatching({ name: "assign", op: "add-edge", left: "l3", right: "r3" })));
    const g = gate({ question: "finish bipartite-matching?" });
    const status = bipartiteMatching({ name: "assign", op: "match" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
