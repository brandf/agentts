// rope trap test workflow (PM
// 2026-12-24d slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rope,
  type RopeResult,
  type RopeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RopeInput { mode: string; label: string }
export interface RopeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RopeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RopeInput,
): RopeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rope({ name: "main", op: "configure", chunks: ["the ", "quick ", "brown ", "fox ", "jumps"] })));
    lines.push(describe(rope({ name: "main", op: "query", start: 4, end: 15 })));
    lines.push(describe(rope({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rope({ name: "main", op: "configure", chunks: ["the ", "quick ", "brown ", "fox ", "jumps"] })));
    lines.push(attempt("bad-op", () => rope({ name: "main", op: "peek" } as unknown as RopeSpec)));
    lines.push(attempt("reconfigure", () => rope({ name: "main", op: "configure", chunks: ["aa", "bb"] })));
    lines.push(attempt("query-before-configure", () => rope({ name: "fresh", op: "query", start: 0, end: 2 })));
    lines.push(attempt("bad-chunk", () => rope({ name: "other", op: "configure", chunks: ["", "bb"] })));
    lines.push(attempt("bad-range", () => rope({ name: "main", op: "query", start: 15, end: 4 })));
    lines.push(attempt("range-out-of-bounds", () => rope({ name: "main", op: "query", start: 4, end: 99 })));
    lines.push(attempt("chunks-on-query", () => rope({ name: "main", op: "query", chunks: ["aa", "bb"], start: 4, end: 15 })));
    lines.push(attempt("secret-name", () => rope({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rope({ name: "main", op: "status", password: "x" } as unknown as RopeSpec)));
    lines.push(attempt("unknown-field", () => rope({ name: "main", op: "status", retries: 3 } as unknown as RopeSpec)));
    lines.push(`clean ${describe(rope({ name: "main", op: "query", start: 4, end: 15 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rope({ name: "main", op: "configure", chunks: ["the ", "quick ", "brown ", "fox ", "jumps"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RopeSpec, RopeResult>("rope", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RopeSpec, RopeResult>("rope", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-range", () =>
      trap<RopeSpec, RopeResult>("rope", { name: "main", op: "query", start: 15, end: 4 })));
    lines.push(`clean ${describe(rope({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rope({ name: "main", op: "configure", chunks: ["the ", "quick ", "brown ", "fox ", "jumps"] })));
    const g = gate({ question: "finish rope?" });
    const status = rope({ name: "main", op: "query", start: 4, end: 15 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
