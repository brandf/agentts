// Escrow trap test workflow (PM
// 2026-12-23j slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  escrow,
  type EscrowResult,
  type EscrowSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EscrowInput { mode: string; label: string }
export interface EscrowOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function fmt(v: number | null): string {
  return v === null ? "null" : v.toFixed(2);
}
function describe(r: EscrowResult): string {
  return `${r.name}:${r.op}:${r.status}:amount=${r.amount}:by=${r.by}:to=${r.to}:holds=${r.holds}:settles=${r.settles}`;
}

export default function run(
  input: EscrowInput,
): EscrowOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(escrow({ name: "deal", op: "hold", amount: 100, by: "alice", to: "bob" })));
    lines.push(describe(escrow({ name: "deal", op: "status" })));
    lines.push(describe(escrow({ name: "deal", op: "release" })));
    lines.push(describe(escrow({ name: "deal", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(escrow({ name: "deal", op: "hold", amount: 100, by: "alice", to: "bob" })));
    lines.push(attempt("bad-op", () => escrow(
      { name: "deal", op: "peek" } as unknown as EscrowSpec)));
    lines.push(attempt("double-hold", () => escrow({ name: "deal", op: "hold", amount: 5, by: "alice", to: "bob" })));
    lines.push(attempt("bad-amount", () => escrow({ name: "deal2", op: "hold", amount: 0, by: "alice", to: "bob" })));
    lines.push(attempt("missing-party", () => escrow({ name: "deal2", op: "hold", amount: 5, by: "alice" })));
    lines.push(attempt("amount-on-release", () => escrow({ name: "deal", op: "release", amount: 100 })));
    lines.push(attempt("secret-name", () => escrow({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => escrow(
      { name: "deal", op: "status", password: "x" } as unknown as EscrowSpec)));
    lines.push(attempt("unknown-field", () => escrow(
      { name: "deal", op: "status", retries: 3 } as unknown as EscrowSpec)));
    lines.push(`clean ${describe(escrow({ name: "deal", op: "refund" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(escrow({ name: "deal", op: "hold", amount: 100, by: "alice", to: "bob" })));
    lines.push(attempt("direct-garbage", () =>
      trap<EscrowSpec, EscrowResult>("escrow", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EscrowSpec, EscrowResult>("escrow", { name: "deal", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-release-before-hold", () =>
      trap<EscrowSpec, EscrowResult>("escrow", { name: "ghost", op: "release" })));
    lines.push(`clean ${describe(escrow({ name: "deal", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(escrow({ name: "deal", op: "hold", amount: 100, by: "alice", to: "bob" })));
    const g = gate({ question: "finish escrow?" });
    lines.push(describe(escrow({ name: "deal", op: "release" })));
    const status = escrow({ name: "deal", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
