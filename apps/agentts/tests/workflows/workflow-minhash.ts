// MinHash trap test workflow (PM
// 2026-12-23l slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  minHash,
  type MinHashResult,
  type MinHashSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MinHashInput { mode: string; label: string }
export interface MinHashOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MinHashResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: MinHashInput,
): MinHashOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(minHash({ name: "sketch", op: "add", item: "alpha" })));
    lines.push(describe(minHash({ name: "sketch", op: "add", item: "beta" })));
    lines.push(describe(minHash({ name: "sketch", op: "add", item: "gamma" })));
    lines.push(describe(minHash({ name: "sketch", op: "merge", signature: [136, 49, 192, 258, 84, 376, 15, 528] })));
    lines.push(describe(minHash({ name: "sketch", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(minHash({ name: "sketch", op: "add", item: "alpha" })));
    lines.push(attempt("bad-op", () => minHash({ name: "sketch", op: "peek" } as unknown as MinHashSpec)));
    lines.push(attempt("duplicate-item", () => minHash({ name: "sketch", op: "add", item: "alpha" })));
    lines.push(attempt("bad-signature", () => minHash({ name: "sketch", op: "merge", signature: [1, 2] })));
    lines.push(attempt("signature-on-add", () => minHash({ name: "sketch", op: "add", item: "beta", signature: [1, 2, 3, 4, 5, 6, 7, 8] })));
    lines.push(attempt("item-on-merge", () => minHash({ name: "sketch", op: "merge", signature: [1, 2, 3, 4, 5, 6, 7, 8], item: "beta" })));
    lines.push(attempt("secret-item", () => minHash({ name: "sketch", op: "add", item: "apiKey" })));
    lines.push(attempt("secret-name", () => minHash({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => minHash({ name: "sketch", op: "status", password: "x" } as unknown as MinHashSpec)));
    lines.push(attempt("unknown-field", () => minHash({ name: "sketch", op: "status", retries: 3 } as unknown as MinHashSpec)));
    lines.push(`clean ${describe(minHash({ name: "sketch", op: "merge", signature: [657, 834, 951, 77, 929, 203, 229, 69] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(minHash({ name: "sketch", op: "add", item: "alpha" })));
    lines.push(attempt("direct-garbage", () =>
      trap<MinHashSpec, MinHashResult>("minHash", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MinHashSpec, MinHashResult>("minHash", { name: "sketch", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-signature-garbage", () =>
      trap<MinHashSpec, MinHashResult>("minHash", { name: "sketch", op: "merge", signature: "nope" })));
    lines.push(`clean ${describe(minHash({ name: "sketch", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(minHash({ name: "sketch", op: "add", item: "alpha" })));
    const g = gate({ question: "finish minhash?" });
    lines.push(describe(minHash({ name: "sketch", op: "add", item: "beta" })));
    const status = minHash({ name: "sketch", op: "estimate", signature: [176, 681, 753, 77, 660, 203, 229, 6] });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
