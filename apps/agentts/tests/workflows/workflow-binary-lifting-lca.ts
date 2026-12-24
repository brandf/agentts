// binary-lifting-lca trap test workflow (PM
// 2026-12-23y slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  binaryLiftingLca,
  type BinaryLiftingLcaResult,
  type BinaryLiftingLcaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BinaryLiftingLcaInput { mode: string; label: string }
export interface BinaryLiftingLcaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BinaryLiftingLcaResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BinaryLiftingLcaInput,
): BinaryLiftingLcaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(binaryLiftingLca({ name: "main", op: "configure", parents: ["a:-", "b:a", "c:a", "d:b", "e:b", "f:c"] })));
    lines.push(describe(binaryLiftingLca({ name: "main", op: "query", a: "d", b: "f" })));
    lines.push(describe(binaryLiftingLca({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(binaryLiftingLca({ name: "main", op: "configure", parents: ["a:-", "b:a", "c:a", "d:b", "e:b", "f:c"] })));
    lines.push(attempt("bad-op", () => binaryLiftingLca({ name: "main", op: "peek" } as unknown as BinaryLiftingLcaSpec)));
    lines.push(attempt("reconfigure", () => binaryLiftingLca({ name: "main", op: "configure", parents: ["a:-"] })));
    lines.push(attempt("query-before-configure", () => binaryLiftingLca({ name: "fresh", op: "query", a: "d", b: "f" })));
    lines.push(attempt("unknown-node", () => binaryLiftingLca({ name: "main", op: "query", a: "d", b: "z" })));
    lines.push(attempt("bad-parents", () => binaryLiftingLca({ name: "other", op: "configure", parents: ["a:b", "b:a"] })));
    lines.push(attempt("parents-on-query", () => binaryLiftingLca({ name: "main", op: "query", a: "d", b: "f", parents: ["a:-"] })));
    lines.push(attempt("secret-name", () => binaryLiftingLca({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => binaryLiftingLca({ name: "main", op: "status", password: "x" } as unknown as BinaryLiftingLcaSpec)));
    lines.push(attempt("unknown-field", () => binaryLiftingLca({ name: "main", op: "status", retries: 3 } as unknown as BinaryLiftingLcaSpec)));
    lines.push(`clean ${describe(binaryLiftingLca({ name: "main", op: "query", a: "d", b: "e" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(binaryLiftingLca({ name: "main", op: "configure", parents: ["a:-", "b:a", "c:a", "d:b", "e:b", "f:c"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BinaryLiftingLcaSpec, BinaryLiftingLcaResult>("binaryLiftingLca", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BinaryLiftingLcaSpec, BinaryLiftingLcaResult>("binaryLiftingLca", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-parents", () =>
      trap<BinaryLiftingLcaSpec, BinaryLiftingLcaResult>("binaryLiftingLca", { name: "other", op: "configure", parents: ["a:b", "b:a"] })));
    lines.push(`clean ${describe(binaryLiftingLca({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(binaryLiftingLca({ name: "main", op: "configure", parents: ["a:-", "b:a", "c:a", "d:b", "e:b", "f:c"] })));
    const g = gate({ question: "finish binary-lifting-lca?" });
    const status = binaryLiftingLca({ name: "main", op: "query", a: "d", b: "f" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
