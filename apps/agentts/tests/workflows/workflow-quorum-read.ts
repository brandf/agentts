// Quorum-read trap test workflow (PM
// 2026-12-23l slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  quorumRead,
  type QuorumReadResult,
  type QuorumReadSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface QuorumReadInput { mode: string; label: string }
export interface QuorumReadOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: QuorumReadResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: QuorumReadInput,
): QuorumReadOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(quorumRead({ name: "replicas", op: "write", replica: "ada", version: 3, data: "red" })));
    lines.push(describe(quorumRead({ name: "replicas", op: "write", replica: "bob", version: 5, data: "blue" })));
    lines.push(describe(quorumRead({ name: "replicas", op: "write", replica: "cy", version: 5, data: "blue" })));
    lines.push(describe(quorumRead({ name: "replicas", op: "read", quorum: 2 })));
    lines.push(describe(quorumRead({ name: "replicas", op: "read", quorum: 3, minVersion: 3 })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(quorumRead({ name: "replicas", op: "write", replica: "ada", version: 2, data: "red" })));
    lines.push(attempt("bad-op", () => quorumRead({ name: "replicas", op: "peek" } as unknown as QuorumReadSpec)));
    lines.push(attempt("version-regression", () => quorumRead({ name: "replicas", op: "write", replica: "ada", version: 1, data: "red" })));
    lines.push(attempt("quorum-too-big", () => quorumRead({ name: "replicas", op: "read", quorum: 2 })));
    lines.push(attempt("stale-quorum", () => quorumRead({ name: "replicas", op: "read", quorum: 1, minVersion: 3 })));
    lines.push(attempt("replica-on-read", () => quorumRead({ name: "replicas", op: "read", quorum: 1, replica: "ada" })));
    lines.push(attempt("quorum-on-write", () => quorumRead({ name: "replicas", op: "write", replica: "bob", version: 4, data: "blue", quorum: 1 })));
    lines.push(attempt("secret-replica", () => quorumRead({ name: "replicas", op: "write", replica: "apiKey", version: 1, data: "red" })));
    lines.push(attempt("secret-name", () => quorumRead({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => quorumRead({ name: "replicas", op: "status", password: "x" } as unknown as QuorumReadSpec)));
    lines.push(attempt("unknown-field", () => quorumRead({ name: "replicas", op: "status", retries: 3 } as unknown as QuorumReadSpec)));
    lines.push(`clean ${describe(quorumRead({ name: "replicas", op: "write", replica: "bob", version: 4, data: "blue" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(quorumRead({ name: "replicas", op: "write", replica: "ada", version: 2, data: "red" })));
    lines.push(attempt("direct-garbage", () =>
      trap<QuorumReadSpec, QuorumReadResult>("quorumRead", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<QuorumReadSpec, QuorumReadResult>("quorumRead", { name: "replicas", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-version-garbage", () =>
      trap<QuorumReadSpec, QuorumReadResult>("quorumRead", { name: "replicas", op: "write", replica: "bob", version: "many", data: "blue" })));
    lines.push(`clean ${describe(quorumRead({ name: "replicas", op: "read", quorum: 1 }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(quorumRead({ name: "replicas", op: "write", replica: "ada", version: 3, data: "red" })));
    const g = gate({ question: "finish quorum-read?" });
    lines.push(describe(quorumRead({ name: "replicas", op: "write", replica: "bob", version: 5, data: "blue" })));
    const status = quorumRead({ name: "replicas", op: "read", quorum: 2 });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
