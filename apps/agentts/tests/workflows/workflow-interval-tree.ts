// interval-tree trap test workflow (PM
// 2026-12-24d slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  intervalTree,
  type IntervalTreeResult,
  type IntervalTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface IntervalTreeInput { mode: string; label: string }
export interface IntervalTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: IntervalTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: IntervalTreeInput,
): IntervalTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(intervalTree({ name: "main", op: "configure", intervals: ["a:1:5", "b:3:8", "c:6:10", "d:9:14", "e:12:16", "f:2:4"] })));
    lines.push(describe(intervalTree({ name: "main", op: "query", point: 7 })));
    lines.push(describe(intervalTree({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(intervalTree({ name: "main", op: "configure", intervals: ["a:1:5", "b:3:8", "c:6:10", "d:9:14", "e:12:16", "f:2:4"] })));
    lines.push(attempt("bad-op", () => intervalTree({ name: "main", op: "peek" } as unknown as IntervalTreeSpec)));
    lines.push(attempt("reconfigure", () => intervalTree({ name: "main", op: "configure", intervals: ["a:1:2", "b:3:4"] })));
    lines.push(attempt("query-before-configure", () => intervalTree({ name: "fresh", op: "query", point: 7 })));
    lines.push(attempt("bad-interval", () => intervalTree({ name: "other", op: "configure", intervals: ["a:5:1", "b:3:4"] })));
    lines.push(attempt("duplicate-interval", () => intervalTree({ name: "other", op: "configure", intervals: ["a:1:2", "a:3:4"] })));
    lines.push(attempt("bad-point", () => intervalTree({ name: "main", op: "query", point: 1.5 })));
    lines.push(attempt("intervals-on-query", () => intervalTree({ name: "main", op: "query", intervals: ["a:1:2", "b:3:4"], point: 7 })));
    lines.push(attempt("secret-name", () => intervalTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => intervalTree({ name: "main", op: "status", password: "x" } as unknown as IntervalTreeSpec)));
    lines.push(attempt("unknown-field", () => intervalTree({ name: "main", op: "status", retries: 3 } as unknown as IntervalTreeSpec)));
    lines.push(`clean ${describe(intervalTree({ name: "main", op: "query", point: 7 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(intervalTree({ name: "main", op: "configure", intervals: ["a:1:5", "b:3:8", "c:6:10", "d:9:14", "e:12:16", "f:2:4"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<IntervalTreeSpec, IntervalTreeResult>("intervalTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<IntervalTreeSpec, IntervalTreeResult>("intervalTree", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-point", () =>
      trap<IntervalTreeSpec, IntervalTreeResult>("intervalTree", { name: "main", op: "query", point: "x" })));
    lines.push(`clean ${describe(intervalTree({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(intervalTree({ name: "main", op: "configure", intervals: ["a:1:5", "b:3:8", "c:6:10", "d:9:14", "e:12:16", "f:2:4"] })));
    const g = gate({ question: "finish interval-tree?" });
    const status = intervalTree({ name: "main", op: "query", point: 7 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
