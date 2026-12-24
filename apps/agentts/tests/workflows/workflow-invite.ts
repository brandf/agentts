// Invite trap test workflow (PM
// 2026-12-23j slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  invite,
  type InviteResult,
  type InviteSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InviteInput { mode: string; label: string }
export interface InviteOut { value: string; lines: string[] }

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
function describe(r: InviteResult): string {
  return `${r.name}:${r.op}:${r.status}:code=${r.code}:uses=${r.uses}:maxUses=${r.maxUses}:remaining=${r.remaining}:by=${r.by}`;
}

export default function run(
  input: InviteInput,
): InviteOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(invite({ name: "door", op: "issue", code: "OPEN-1", maxUses: 2 })));
    lines.push(describe(invite({ name: "door", op: "redeem", code: "OPEN-1", by: "ann" })));
    lines.push(describe(invite({ name: "door", op: "redeem", code: "OPEN-1", by: "ben" })));
    lines.push(describe(invite({ name: "door", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(invite({ name: "door", op: "issue", code: "OPEN-1", maxUses: 1 })));
    lines.push(describe(invite({ name: "door", op: "redeem", code: "OPEN-1", by: "ann" })));
    lines.push(attempt("bad-op", () => invite(
      { name: "door", op: "peek" } as unknown as InviteSpec)));
    lines.push(attempt("redeem-exhausted", () => invite({ name: "door", op: "redeem", code: "OPEN-1", by: "ben" })));
    lines.push(attempt("redeem-wrong-code", () => invite({ name: "door", op: "redeem", code: "NOPE", by: "ben" })));
    lines.push(attempt("reissue", () => invite({ name: "door", op: "issue", code: "OPEN-2" })));
    lines.push(attempt("maxuses-on-redeem", () => invite({ name: "door", op: "redeem", code: "OPEN-1", by: "ben", maxUses: 5 })));
    lines.push(attempt("secret-name", () => invite({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => invite(
      { name: "door", op: "status", password: "x" } as unknown as InviteSpec)));
    lines.push(attempt("unknown-field", () => invite(
      { name: "door", op: "status", retries: 3 } as unknown as InviteSpec)));
    lines.push(`clean ${describe(invite({ name: "door", op: "status" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(invite({ name: "door", op: "issue", code: "OPEN-1", maxUses: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<InviteSpec, InviteResult>("invite", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InviteSpec, InviteResult>("invite", { name: "door", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-redeem-before-issue", () =>
      trap<InviteSpec, InviteResult>("invite", { name: "ghost", op: "redeem", code: "X", by: "ann" })));
    lines.push(`clean ${describe(invite({ name: "door", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(invite({ name: "door", op: "issue", code: "OPEN-1", maxUses: 2 })));
    const g = gate({ question: "finish invite?" });
    lines.push(describe(invite({ name: "door", op: "redeem", code: "OPEN-1", by: "ann" })));
    const status = invite({ name: "door", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
