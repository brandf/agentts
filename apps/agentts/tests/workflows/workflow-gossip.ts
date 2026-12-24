// Gossip trap test workflow (PM
// 2026-12-23k slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gossip,
  type GossipResult,
  type GossipSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GossipInput { mode: string; label: string }
export interface GossipOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GossipResult): string {
  return `${r.name}:${r.op}:${r.status}:peer=${r.peer ?? "-"}:version=${r.version ?? "-"}:value=${r.value ?? "-"}:peers=${r.peers}:totalVersion=${r.totalVersion}:merges=${r.merges}:duplicates=${r.duplicates}`;
}

export default function run(
  input: GossipInput,
): GossipOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gossip({ name: "cluster", op: "merge", peer: "ada", version: 1, value: "up" })));
    lines.push(describe(gossip({ name: "cluster", op: "merge", peer: "bob", version: 1, value: "up" })));
    lines.push(describe(gossip({ name: "cluster", op: "merge", peer: "ada", version: 2, value: "down" })));
    lines.push(describe(gossip({ name: "cluster", op: "merge", peer: "ada", version: 2, value: "down" })));
    lines.push(describe(gossip({ name: "cluster", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gossip({ name: "cluster", op: "merge", peer: "ada", version: 2, value: "down" })));
    lines.push(attempt("bad-op", () => gossip(
      { name: "cluster", op: "peek" } as unknown as GossipSpec)));
    lines.push(attempt("stale-version", () => gossip({ name: "cluster", op: "merge", peer: "ada", version: 1, value: "up" })));
    lines.push(attempt("version-conflict", () => gossip({ name: "cluster", op: "merge", peer: "ada", version: 2, value: "up" })));
    lines.push(attempt("version-zero", () => gossip({ name: "cluster", op: "merge", peer: "bob", version: 0, value: "up" })));
    lines.push(attempt("peer-on-status", () => gossip({ name: "cluster", op: "status", peer: "ada" })));
    lines.push(attempt("secret-name", () => gossip({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gossip(
      { name: "cluster", op: "status", password: "x" } as unknown as GossipSpec)));
    lines.push(attempt("unknown-field", () => gossip(
      { name: "cluster", op: "status", retries: 3 } as unknown as GossipSpec)));
    lines.push(`clean ${describe(gossip({ name: "cluster", op: "merge", peer: "bob", version: 1, value: "up" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gossip({ name: "cluster", op: "merge", peer: "ada", version: 1, value: "up" })));
    lines.push(attempt("direct-garbage", () =>
      trap<GossipSpec, GossipResult>("gossip", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GossipSpec, GossipResult>("gossip", { name: "cluster", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-version-garbage", () =>
      trap<GossipSpec, GossipResult>("gossip", { name: "cluster", op: "merge", peer: "bob", version: "two", value: "up" })));
    lines.push(`clean ${describe(gossip({ name: "cluster", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gossip({ name: "cluster", op: "merge", peer: "ada", version: 1, value: "up" })));
    const g = gate({ question: "finish gossip?" });
    lines.push(describe(gossip({ name: "cluster", op: "merge", peer: "bob", version: 1, value: "up" })));
    const status = gossip({ name: "cluster", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
