// Consistent-hash trap test workflow (PM
// 2026-12-23l slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  consistentHash,
  type ConsistentHashResult,
  type ConsistentHashSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConsistentHashInput { mode: string; label: string }
export interface ConsistentHashOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ConsistentHashResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: ConsistentHashInput,
): ConsistentHashOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(consistentHash({ name: "ring", op: "add", node: "ada", weight: 2 })));
    lines.push(describe(consistentHash({ name: "ring", op: "add", node: "bob" })));
    lines.push(describe(consistentHash({ name: "ring", op: "add", node: "cy", weight: 3 })));
    lines.push(describe(consistentHash({ name: "ring", op: "lookup", key: "job-a" })));
    lines.push(describe(consistentHash({ name: "ring", op: "remove", node: "bob" })));
    lines.push(describe(consistentHash({ name: "ring", op: "lookup", key: "job-a" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(consistentHash({ name: "ring", op: "add", node: "ada", weight: 2 })));
    lines.push(attempt("bad-op", () => consistentHash({ name: "ring", op: "peek" } as unknown as ConsistentHashSpec)));
    lines.push(attempt("duplicate-node", () => consistentHash({ name: "ring", op: "add", node: "ada" })));
    lines.push(attempt("remove-unknown", () => consistentHash({ name: "ring", op: "remove", node: "bob" })));
    lines.push(attempt("weight-zero", () => consistentHash({ name: "ring", op: "add", node: "bob", weight: 0 })));
    lines.push(attempt("key-on-add", () => consistentHash({ name: "ring", op: "add", node: "bob", key: "job-a" })));
    lines.push(attempt("node-on-lookup", () => consistentHash({ name: "ring", op: "lookup", key: "job-a", node: "ada" })));
    lines.push(attempt("secret-node", () => consistentHash({ name: "ring", op: "add", node: "apiKey" })));
    lines.push(attempt("secret-name", () => consistentHash({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => consistentHash({ name: "ring", op: "status", password: "x" } as unknown as ConsistentHashSpec)));
    lines.push(attempt("unknown-field", () => consistentHash({ name: "ring", op: "status", retries: 3 } as unknown as ConsistentHashSpec)));
    lines.push(`clean ${describe(consistentHash({ name: "ring", op: "lookup", key: "beta" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(consistentHash({ name: "ring", op: "add", node: "ada", weight: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ConsistentHashSpec, ConsistentHashResult>("consistentHash", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConsistentHashSpec, ConsistentHashResult>("consistentHash", { name: "ring", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-weight-garbage", () =>
      trap<ConsistentHashSpec, ConsistentHashResult>("consistentHash", { name: "ring", op: "add", node: "bob", weight: "many" })));
    lines.push(`clean ${describe(consistentHash({ name: "ring", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(consistentHash({ name: "ring", op: "add", node: "ada", weight: 2 })));
    const g = gate({ question: "finish consistent-hash?" });
    lines.push(describe(consistentHash({ name: "ring", op: "add", node: "bob" })));
    const status = consistentHash({ name: "ring", op: "lookup", key: "job-a" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
