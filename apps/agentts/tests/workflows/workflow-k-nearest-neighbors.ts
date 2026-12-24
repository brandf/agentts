// k-nearest-neighbors trap test workflow (PM
// 2026-12-23t slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kNearestNeighbors,
  type KNearestNeighborsResult,
  type KNearestNeighborsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KNearestNeighborsInput { mode: string; label: string }
export interface KNearestNeighborsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KNearestNeighborsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:examples=${r.examples.join(";") || "-"}:classifications=${r.classifications.join(";") || "-"}`;
}

export default function run(
  input: KNearestNeighborsInput,
): KNearestNeighborsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kNearestNeighbors({ name: "cases", op: "add-example", id: "a", label: "red", x: 0, y: 0 })));
    lines.push(describe(kNearestNeighbors({ name: "cases", op: "add-example", id: "b", label: "red", x: 1, y: 0 })));
    lines.push(describe(kNearestNeighbors({ name: "cases", op: "add-example", id: "c", label: "blue", x: 10, y: 10 })));
    lines.push(describe(kNearestNeighbors({ name: "cases", op: "add-example", id: "d", label: "blue", x: 11, y: 10 })));
    lines.push(describe(kNearestNeighbors({ name: "cases", op: "classify", x: 1, y: 1, k: 3 })));
    lines.push(describe(kNearestNeighbors({ name: "cases", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kNearestNeighbors({ name: "cases", op: "add-example", id: "a", label: "red", x: 0, y: 0 })));
    lines.push(describe(kNearestNeighbors({ name: "cases", op: "add-example", id: "c", label: "blue", x: 10, y: 10 })));
    lines.push(attempt("bad-op", () => kNearestNeighbors({ name: "cases", op: "peek" } as unknown as KNearestNeighborsSpec)));
    lines.push(attempt("duplicate-id", () => kNearestNeighbors({ name: "cases", op: "add-example", id: "a", label: "blue", x: 9, y: 9 })));
    lines.push(attempt("classify-empty", () => kNearestNeighbors({ name: "fresh", op: "classify", x: 0, y: 0, k: 1 })));
    lines.push(attempt("k-too-big", () => kNearestNeighbors({ name: "cases", op: "classify", x: 0, y: 0, k: 99 })));
    lines.push(attempt("k-on-add", () => kNearestNeighbors({ name: "cases", op: "add-example", id: "z", label: "red", x: 2, y: 2, k: 1 })));
    lines.push(attempt("bad-x", () => kNearestNeighbors({ name: "cases", op: "add-example", id: "z", label: "red", x: "east", y: 0 } as unknown as KNearestNeighborsSpec)));
    lines.push(attempt("secret-name", () => kNearestNeighbors({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kNearestNeighbors({ name: "cases", op: "status", password: "x" } as unknown as KNearestNeighborsSpec)));
    lines.push(attempt("unknown-field", () => kNearestNeighbors({ name: "cases", op: "status", retries: 3 } as unknown as KNearestNeighborsSpec)));
    lines.push(`clean ${describe(kNearestNeighbors({ name: "cases", op: "classify", x: 0, y: 1, k: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kNearestNeighbors({ name: "cases", op: "add-example", id: "a", label: "red", x: 0, y: 0 })));
    lines.push(attempt("direct-garbage", () =>
      trap<KNearestNeighborsSpec, KNearestNeighborsResult>("kNearestNeighbors", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KNearestNeighborsSpec, KNearestNeighborsResult>("kNearestNeighbors", { name: "cases", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-x-garbage", () =>
      trap<KNearestNeighborsSpec, KNearestNeighborsResult>("kNearestNeighbors", { name: "cases", op: "add-example", id: "b", label: "red", x: "east", y: 1 })));
    lines.push(`clean ${describe(kNearestNeighbors({ name: "cases", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kNearestNeighbors({ name: "cases", op: "add-example", id: "a", label: "red", x: 0, y: 0 })));
    lines.push(describe(kNearestNeighbors({ name: "cases", op: "add-example", id: "c", label: "blue", x: 10, y: 10 })));
    const g = gate({ question: "finish k-nearest-neighbors?" });
    const status = kNearestNeighbors({ name: "cases", op: "classify", x: 0, y: 1, k: 1 });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
