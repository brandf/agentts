// Shard-map trap test workflow (PM
// 2026-12-23l slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  shardMap,
  type ShardMapResult,
  type ShardMapSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ShardMapInput { mode: string; label: string }
export interface ShardMapOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ShardMapResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: ShardMapInput,
): ShardMapOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(shardMap({ name: "shards", op: "assign", shard: "s1", node: "ada" })));
    lines.push(describe(shardMap({ name: "shards", op: "assign", shard: "s2", node: "ada" })));
    lines.push(describe(shardMap({ name: "shards", op: "assign", shard: "s3", node: "ada" })));
    lines.push(describe(shardMap({ name: "shards", op: "assign", shard: "s4", node: "bob" })));
    lines.push(describe(shardMap({ name: "shards", op: "rebalance", nodes: ["ada", "bob"] })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(shardMap({ name: "shards", op: "assign", shard: "s1", node: "ada" })));
    lines.push(attempt("bad-op", () => shardMap({ name: "shards", op: "peek" } as unknown as ShardMapSpec)));
    lines.push(attempt("duplicate-shard", () => shardMap({ name: "shards", op: "assign", shard: "s1", node: "bob" })));
    lines.push(attempt("empty-nodes", () => shardMap({ name: "shards", op: "rebalance", nodes: [] })));
    lines.push(attempt("duplicate-node", () => shardMap({ name: "shards", op: "rebalance", nodes: ["ada", "ada"] })));
    lines.push(attempt("shard-on-rebalance", () => shardMap({ name: "shards", op: "rebalance", nodes: ["ada"], shard: "s1" })));
    lines.push(attempt("nodes-on-assign", () => shardMap({ name: "shards", op: "assign", shard: "s2", node: "bob", nodes: ["ada"] })));
    lines.push(attempt("secret-node", () => shardMap({ name: "shards", op: "assign", shard: "s2", node: "apiKey" })));
    lines.push(attempt("secret-name", () => shardMap({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => shardMap({ name: "shards", op: "status", password: "x" } as unknown as ShardMapSpec)));
    lines.push(attempt("unknown-field", () => shardMap({ name: "shards", op: "status", retries: 3 } as unknown as ShardMapSpec)));
    lines.push(`clean ${describe(shardMap({ name: "shards", op: "assign", shard: "s2", node: "bob" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(shardMap({ name: "shards", op: "assign", shard: "s1", node: "ada" })));
    lines.push(attempt("direct-garbage", () =>
      trap<ShardMapSpec, ShardMapResult>("shardMap", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ShardMapSpec, ShardMapResult>("shardMap", { name: "shards", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-nodes-garbage", () =>
      trap<ShardMapSpec, ShardMapResult>("shardMap", { name: "shards", op: "rebalance", nodes: "ada" })));
    lines.push(`clean ${describe(shardMap({ name: "shards", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(shardMap({ name: "shards", op: "assign", shard: "s1", node: "ada" })));
    const g = gate({ question: "finish shard-map?" });
    lines.push(describe(shardMap({ name: "shards", op: "assign", shard: "s2", node: "ada" })));
    const status = shardMap({ name: "shards", op: "rebalance", nodes: ["ada", "bob"] });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
