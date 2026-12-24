// closest-pair trap test workflow (PM
// 2026-12-23s slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  closestPair,
  type ClosestPairResult,
  type ClosestPairSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ClosestPairInput { mode: string; label: string }
export interface ClosestPairOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ClosestPairResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:points=${r.points.join(";") || "-"}:pairs=${r.pairs.join(";") || "-"}`;
}

export default function run(
  input: ClosestPairInput,
): ClosestPairOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(closestPair({ name: "embeds", op: "add-point", id: "a", x: 0, y: 0 })));
    lines.push(describe(closestPair({ name: "embeds", op: "add-point", id: "b", x: 3, y: 4 })));
    lines.push(describe(closestPair({ name: "embeds", op: "add-point", id: "c", x: 1, y: 1 })));
    lines.push(describe(closestPair({ name: "embeds", op: "add-point", id: "d", x: 10, y: 10 })));
    lines.push(describe(closestPair({ name: "embeds", op: "closest" })));
    lines.push(describe(closestPair({ name: "embeds", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(closestPair({ name: "embeds", op: "add-point", id: "a", x: 0, y: 0 })));
    lines.push(describe(closestPair({ name: "embeds", op: "add-point", id: "b", x: 3, y: 4 })));
    lines.push(attempt("bad-op", () => closestPair({ name: "embeds", op: "peek" } as unknown as ClosestPairSpec)));
    lines.push(attempt("duplicate-point", () => closestPair({ name: "embeds", op: "add-point", id: "z", x: 0, y: 0 })));
    lines.push(attempt("duplicate-id", () => closestPair({ name: "embeds", op: "add-point", id: "a", x: 9, y: 9 })));
    lines.push(attempt("closest-too-few", () => closestPair({ name: "fresh", op: "closest" })));
    lines.push(attempt("x-on-closest", () => closestPair({ name: "embeds", op: "closest", x: 1 })));
    lines.push(attempt("bad-x", () => closestPair({ name: "embeds", op: "add-point", id: "z", x: "east", y: 0 } as unknown as ClosestPairSpec)));
    lines.push(attempt("secret-name", () => closestPair({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => closestPair({ name: "embeds", op: "status", password: "x" } as unknown as ClosestPairSpec)));
    lines.push(attempt("unknown-field", () => closestPair({ name: "embeds", op: "status", retries: 3 } as unknown as ClosestPairSpec)));
    lines.push(`clean ${describe(closestPair({ name: "embeds", op: "closest" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(closestPair({ name: "embeds", op: "add-point", id: "a", x: 0, y: 0 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ClosestPairSpec, ClosestPairResult>("closestPair", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ClosestPairSpec, ClosestPairResult>("closestPair", { name: "embeds", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-x-garbage", () =>
      trap<ClosestPairSpec, ClosestPairResult>("closestPair", { name: "embeds", op: "add-point", id: "b", x: "east", y: 1 })));
    lines.push(`clean ${describe(closestPair({ name: "embeds", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(closestPair({ name: "embeds", op: "add-point", id: "a", x: 0, y: 0 })));
    lines.push(describe(closestPair({ name: "embeds", op: "add-point", id: "b", x: 3, y: 4 })));
    const g = gate({ question: "finish closest-pair?" });
    const status = closestPair({ name: "embeds", op: "closest" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
