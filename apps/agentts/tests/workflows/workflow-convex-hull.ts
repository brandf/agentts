// convex-hull trap test workflow (PM
// 2026-12-23q slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  convexHull,
  type ConvexHullResult,
  type ConvexHullSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConvexHullInput { mode: string; label: string }
export interface ConvexHullOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ConvexHullResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:points=${r.points.join(";") || "-"}:hulls=${r.hulls.join(";") || "-"}`;
}

export default function run(
  input: ConvexHullInput,
): ConvexHullOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "a", x: 0, y: 0 })));
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "b", x: 10, y: 0 })));
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "c", x: 10, y: 10 })));
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "d", x: 0, y: 10 })));
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "e", x: 5, y: 5 })));
    lines.push(describe(convexHull({ name: "cloud", op: "hull" })));
    lines.push(describe(convexHull({ name: "cloud", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "a", x: 0, y: 0 })));
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "b", x: 10, y: 0 })));
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "c", x: 10, y: 10 })));
    lines.push(attempt("bad-op", () => convexHull({ name: "cloud", op: "peek" } as unknown as ConvexHullSpec)));
    lines.push(attempt("duplicate-point", () => convexHull({ name: "cloud", op: "add-point", point: "a", x: 1, y: 1 })));
    lines.push(attempt("duplicate-coords", () => convexHull({ name: "cloud", op: "add-point", point: "z", x: 0, y: 0 })));
    lines.push(describe(convexHull({ name: "fresh", op: "add-point", point: "p", x: 0, y: 0 })));
    lines.push(describe(convexHull({ name: "fresh", op: "add-point", point: "q", x: 1, y: 1 })));
    lines.push(attempt("hull-under-three", () => convexHull({ name: "fresh", op: "hull" })));
    lines.push(attempt("x-on-hull", () => convexHull({ name: "cloud", op: "hull", x: 1 })));
    lines.push(attempt("coord-out-of-range", () => convexHull({ name: "cloud", op: "add-point", point: "w", x: 99999, y: 0 })));
    lines.push(attempt("secret-name", () => convexHull({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => convexHull({ name: "cloud", op: "status", password: "x" } as unknown as ConvexHullSpec)));
    lines.push(attempt("unknown-field", () => convexHull({ name: "cloud", op: "status", retries: 3 } as unknown as ConvexHullSpec)));
    lines.push(`clean ${describe(convexHull({ name: "cloud", op: "hull" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "a", x: 0, y: 0 })));
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "b", x: 10, y: 0 })));
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "c", x: 10, y: 10 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ConvexHullSpec, ConvexHullResult>("convexHull", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConvexHullSpec, ConvexHullResult>("convexHull", { name: "cloud", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-x-garbage", () =>
      trap<ConvexHullSpec, ConvexHullResult>("convexHull", { name: "cloud", op: "add-point", point: "d", x: "x", y: 0 })));
    lines.push(`clean ${describe(convexHull({ name: "cloud", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "a", x: 0, y: 0 })));
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "b", x: 10, y: 0 })));
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "c", x: 10, y: 10 })));
    lines.push(describe(convexHull({ name: "cloud", op: "add-point", point: "d", x: 0, y: 10 })));
    const g = gate({ question: "finish convex-hull?" });
    const status = convexHull({ name: "cloud", op: "hull" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
