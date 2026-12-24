// jump-consistent-hash trap test workflow (PM
// 2026-12-24f slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  jumpConsistentHash,
  type JumpConsistentHashResult,
  type JumpConsistentHashSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface JumpConsistentHashInput { mode: string; label: string }
export interface JumpConsistentHashOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: JumpConsistentHashResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: JumpConsistentHashInput,
): JumpConsistentHashOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(jumpConsistentHash({ name: "main", op: "configure", buckets: 16, keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(describe(jumpConsistentHash({ name: "main", op: "query", probe: "theta" })));
    lines.push(describe(jumpConsistentHash({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(jumpConsistentHash({ name: "main", op: "configure", buckets: 16, keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(attempt("bad-op", () => jumpConsistentHash({ name: "main", op: "peek" } as unknown as JumpConsistentHashSpec)));
    lines.push(attempt("reconfigure", () => jumpConsistentHash({ name: "main", op: "configure", buckets: 16, keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(attempt("query-before-configure", () => jumpConsistentHash({ name: "fresh", op: "query", probe: "theta" })));
    lines.push(attempt("bad-buckets", () => jumpConsistentHash({ name: "other", op: "configure", buckets: 1, keys: ["alpha"] })));
    lines.push(attempt("bad-keys", () => jumpConsistentHash({ name: "other", op: "configure", buckets: 16, keys: ["alpha", "alpha"] })));
    lines.push(attempt("bad-probe", () => jumpConsistentHash({ name: "main", op: "query", probe: "Theta!" })));
    lines.push(attempt("buckets-on-query", () => jumpConsistentHash({ name: "main", op: "query", buckets: 16, probe: "theta" })));
    lines.push(attempt("secret-name", () => jumpConsistentHash({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => jumpConsistentHash({ name: "main", op: "status", password: "x" } as unknown as JumpConsistentHashSpec)));
    lines.push(attempt("unknown-field", () => jumpConsistentHash({ name: "main", op: "status", retries: 3 } as unknown as JumpConsistentHashSpec)));
    lines.push(`clean ${describe(jumpConsistentHash({ name: "main", op: "query", probe: "theta" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(jumpConsistentHash({ name: "main", op: "configure", buckets: 16, keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<JumpConsistentHashSpec, JumpConsistentHashResult>("jumpConsistentHash", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<JumpConsistentHashSpec, JumpConsistentHashResult>("jumpConsistentHash", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-buckets", () =>
      trap<JumpConsistentHashSpec, JumpConsistentHashResult>("jumpConsistentHash", { name: "other", op: "configure", buckets: 1, keys: ["alpha"] })));
    lines.push(`clean ${describe(jumpConsistentHash({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(jumpConsistentHash({ name: "main", op: "configure", buckets: 16, keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    const g = gate({ question: "finish jump-consistent-hash?" });
    const status = jumpConsistentHash({ name: "main", op: "query", probe: "theta" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
