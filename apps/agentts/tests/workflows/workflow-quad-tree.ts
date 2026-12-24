// quad-tree trap test workflow (PM
// 2026-12-24f slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  quadTree,
  type QuadTreeResult,
  type QuadTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface QuadTreeInput { mode: string; label: string }
export interface QuadTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: QuadTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: QuadTreeInput,
): QuadTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(quadTree({ name: "main", op: "configure", points: ["1:1", "2:3", "3:2", "9:1", "10:4", "12:12", "13:9", "4:12"], capacity: 2 })));
    lines.push(describe(quadTree({ name: "main", op: "query", x: 2, y: 2 })));
    lines.push(describe(quadTree({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(quadTree({ name: "main", op: "configure", points: ["1:1", "2:3", "3:2", "9:1", "10:4", "12:12", "13:9", "4:12"], capacity: 2 })));
    lines.push(attempt("bad-op", () => quadTree({ name: "main", op: "peek" } as unknown as QuadTreeSpec)));
    lines.push(attempt("reconfigure", () => quadTree({ name: "main", op: "configure", points: ["1:1", "2:3", "3:2", "9:1", "10:4", "12:12", "13:9", "4:12"], capacity: 2 })));
    lines.push(attempt("query-before-configure", () => quadTree({ name: "fresh", op: "query", x: 2, y: 2 })));
    lines.push(attempt("bad-points", () => quadTree({ name: "other", op: "configure", points: ["1:1", "1:1"], capacity: 2 })));
    lines.push(attempt("bad-capacity", () => quadTree({ name: "other", op: "configure", points: ["1:1"], capacity: 0 })));
    lines.push(attempt("bad-point", () => quadTree({ name: "main", op: "query", x: 16, y: 0 })));
    lines.push(attempt("points-on-query", () => quadTree({ name: "main", op: "query", points: ["1:1"], x: 2, y: 2 })));
    lines.push(attempt("secret-name", () => quadTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => quadTree({ name: "main", op: "status", password: "x" } as unknown as QuadTreeSpec)));
    lines.push(attempt("unknown-field", () => quadTree({ name: "main", op: "status", retries: 3 } as unknown as QuadTreeSpec)));
    lines.push(`clean ${describe(quadTree({ name: "main", op: "query", x: 2, y: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(quadTree({ name: "main", op: "configure", points: ["1:1", "2:3", "3:2", "9:1", "10:4", "12:12", "13:9", "4:12"], capacity: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<QuadTreeSpec, QuadTreeResult>("quadTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<QuadTreeSpec, QuadTreeResult>("quadTree", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-point", () =>
      trap<QuadTreeSpec, QuadTreeResult>("quadTree", { name: "main", op: "query", x: 0, y: 99 })));
    lines.push(`clean ${describe(quadTree({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(quadTree({ name: "main", op: "configure", points: ["1:1", "2:3", "3:2", "9:1", "10:4", "12:12", "13:9", "4:12"], capacity: 2 })));
    const g = gate({ question: "finish quad-tree?" });
    const status = quadTree({ name: "main", op: "query", x: 2, y: 2 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
