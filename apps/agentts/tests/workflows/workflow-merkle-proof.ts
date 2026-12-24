// Merkle-proof trap test workflow (PM
// 2026-12-23i slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  merkleProof,
  type MerkleProofResult,
  type MerkleProofSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MerkleProofInput { mode: string; label: string }
export interface MerkleProofOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MerkleProofResult): string {
  return `${r.name}:${r.op}:${r.status}:leaves=${r.leaves}` +
    `:index=${r.index}:proof=${r.proof.length}:valid=${r.valid}` +
    `:root64=${typeof r.root === "string" && r.root.length === 64}`;
}

export default function run(
  input: MerkleProofInput,
): MerkleProofOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const first = merkleProof({ name: "tree", op: "commit",
      leaves: ["a", "b", "c", "d"] });
    lines.push(describe(first));
    const proved = merkleProof({ name: "tree", op: "prove", index: 2 });
    lines.push(describe(proved));
    lines.push(describe(merkleProof({ name: "tree", op: "verify",
      leaf: "c", proof: proved.proof })));
    lines.push(describe(merkleProof({ name: "tree", op: "status" })));
    return { value: `${input.mode}:${describe(first)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(merkleProof({ name: "tree", op: "commit",
      leaves: ["a", "b", "c", "d"] })));
    const proved = merkleProof({ name: "tree", op: "prove", index: 2 });
    lines.push(attempt("bad-op", () => merkleProof(
      { name: "tree", op: "peek" } as unknown as MerkleProofSpec)));
    lines.push(attempt("commit-drift", () => merkleProof(
      { name: "tree", op: "commit", leaves: ["a", "b"] })));
    lines.push(attempt("bad-index", () => merkleProof(
      { name: "tree", op: "prove", index: 9 })));
    lines.push(attempt("tampered-verify", () => merkleProof(
      { name: "tree", op: "verify", leaf: "evil", proof: proved.proof })));
    lines.push(attempt("prove-before-commit", () => merkleProof(
      { name: "ghost", op: "prove", index: 0 })));
    lines.push(attempt("secret-leaf", () => merkleProof(
      { name: "tree", op: "verify", leaf: "apiKey", proof: [] })));
    lines.push(attempt("secret-name", () => merkleProof(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => merkleProof(
      { name: "tree", op: "status",
        password: "x" } as unknown as MerkleProofSpec)));
    lines.push(attempt("unknown-field", () => merkleProof(
      { name: "tree", op: "status",
        retries: 3 } as unknown as MerkleProofSpec)));
    lines.push(attempt("leaves-on-status", () => merkleProof(
      { name: "tree", op: "status", leaves: ["a"] })));
    lines.push(`clean ${describe(merkleProof(
      { name: "tree", op: "prove", index: 0 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(merkleProof({ name: "tree", op: "commit",
      leaves: ["a", "b", "c", "d"] })));
    const proved = merkleProof({ name: "tree", op: "prove", index: 1 });
    lines.push(attempt("direct-garbage", () =>
      trap<MerkleProofSpec, MerkleProofResult>("merkleProof", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MerkleProofSpec, MerkleProofResult>("merkleProof", {
        name: "tree", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-tamper", () =>
      trap<MerkleProofSpec, MerkleProofResult>("merkleProof", {
        name: "tree", op: "verify", leaf: "evil", proof: proved.proof,
      })));
    lines.push(`clean ${describe(merkleProof(
      { name: "tree", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(merkleProof({ name: "tree", op: "commit",
      leaves: ["a", "b", "c", "d"] })));
    const g = gate({ question: "finish merkle-proof?" });
    const proved = merkleProof({ name: "tree", op: "prove", index: 3 });
    lines.push(describe(proved));
    lines.push(describe(merkleProof({ name: "tree", op: "verify",
      leaf: "d", proof: proved.proof })));
    const status = merkleProof({ name: "tree", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
