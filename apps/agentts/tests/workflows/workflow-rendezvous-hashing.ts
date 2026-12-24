// rendezvous-hashing trap test workflow (PM
// 2026-12-24a slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rendezvousHashing,
  type RendezvousHashingResult,
  type RendezvousHashingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RendezvousHashingInput { mode: string; label: string }
export interface RendezvousHashingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RendezvousHashingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RendezvousHashingInput,
): RendezvousHashingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rendezvousHashing({ name: "main", op: "configure", nodes: ["east", "west", "north"], keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(describe(rendezvousHashing({ name: "main", op: "assign", without: "west" })));
    lines.push(describe(rendezvousHashing({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rendezvousHashing({ name: "main", op: "configure", nodes: ["east", "west", "north"], keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(attempt("bad-op", () => rendezvousHashing({ name: "main", op: "peek" } as unknown as RendezvousHashingSpec)));
    lines.push(attempt("reconfigure", () => rendezvousHashing({ name: "main", op: "configure", nodes: ["east"], keys: ["alpha"] })));
    lines.push(attempt("assign-before-configure", () => rendezvousHashing({ name: "fresh", op: "assign", without: "west" })));
    lines.push(attempt("duplicate-node", () => rendezvousHashing({ name: "other", op: "configure", nodes: ["east", "east"], keys: ["alpha"] })));
    lines.push(attempt("empty-nodes", () => rendezvousHashing({ name: "other", op: "configure", nodes: [], keys: ["alpha"] })));
    lines.push(attempt("duplicate-key", () => rendezvousHashing({ name: "other", op: "configure", nodes: ["east"], keys: ["alpha", "alpha"] })));
    lines.push(attempt("unknown-node", () => rendezvousHashing({ name: "main", op: "assign", without: "south" })));
    lines.push(attempt("nodes-on-assign", () => rendezvousHashing({ name: "main", op: "assign", without: "west", nodes: ["east"] })));
    lines.push(attempt("secret-name", () => rendezvousHashing({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rendezvousHashing({ name: "main", op: "status", password: "x" } as unknown as RendezvousHashingSpec)));
    lines.push(attempt("unknown-field", () => rendezvousHashing({ name: "main", op: "status", retries: 3 } as unknown as RendezvousHashingSpec)));
    lines.push(`clean ${describe(rendezvousHashing({ name: "main", op: "assign", without: "west" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rendezvousHashing({ name: "main", op: "configure", nodes: ["east", "west", "north"], keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RendezvousHashingSpec, RendezvousHashingResult>("rendezvousHashing", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RendezvousHashingSpec, RendezvousHashingResult>("rendezvousHashing", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate-node", () =>
      trap<RendezvousHashingSpec, RendezvousHashingResult>("rendezvousHashing", { name: "other", op: "configure", nodes: ["east", "east"], keys: ["alpha"] })));
    lines.push(`clean ${describe(rendezvousHashing({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rendezvousHashing({ name: "main", op: "configure", nodes: ["east", "west", "north"], keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    const g = gate({ question: "finish rendezvous-hashing?" });
    const status = rendezvousHashing({ name: "main", op: "assign", without: "west" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
