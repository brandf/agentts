// rank-biserial trap test workflow (PM 2026-12-24z slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rankBiserial,
  type RankBiserialResult,
  type RankBiserialSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RankBiserialInput { mode: string; label: string }
export interface RankBiserialOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RankBiserialResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RankBiserialInput,
): RankBiserialOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rankBiserial({ name: "main", op: "configure", groupA: [1, 4, 6, 8], groupB: [4, 7, 8, 10] })));
    lines.push(describe(rankBiserial({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(rankBiserial({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rankBiserial({ name: "main", op: "configure", groupA: [1, 4, 6, 8], groupB: [4, 7, 8, 10] })));
    lines.push(attempt("bad-op", () => rankBiserial({ name: "main", op: "peek" } as unknown as RankBiserialSpec)));
    lines.push(attempt("reconfigure", () => rankBiserial({ name: "main", op: "configure", groupA: [1, 4, 6, 8], groupB: [4, 7, 8, 10] })));
    lines.push(attempt("query-before-configure", () => rankBiserial({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => rankBiserial({ name: "other", op: "configure", groupA: [1], groupB: [4, 7, 8, 10] } as unknown as RankBiserialSpec)));
    lines.push(attempt("bad-groupB", () => rankBiserial({ name: "other", op: "configure", groupA: [1, 4, 6, 8], groupB: [4] } as unknown as RankBiserialSpec)));
    lines.push(attempt("bad-probe", () => rankBiserial({ name: "main", op: "query", probe: 0 } as unknown as RankBiserialSpec)));
    lines.push(attempt("groupA-on-query", () => rankBiserial({ name: "main", op: "query", groupA: [1, 4, 6, 8], probe: 1 } as unknown as RankBiserialSpec)));
    lines.push(attempt("secret-name", () => rankBiserial({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rankBiserial({ name: "main", op: "status", password: "x" } as unknown as RankBiserialSpec)));
    lines.push(attempt("unknown-field", () => rankBiserial({ name: "main", op: "status", retries: 3 } as unknown as RankBiserialSpec)));
    lines.push(`clean ${describe(rankBiserial({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rankBiserial({ name: "main", op: "configure", groupA: [1, 4, 6, 8], groupB: [4, 7, 8, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RankBiserialSpec, RankBiserialResult>("rankBiserial", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RankBiserialSpec, RankBiserialResult>("rankBiserial", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groupB", () =>
      trap<RankBiserialSpec, RankBiserialResult>("rankBiserial", { name: "other", op: "configure", groupA: [1, 4, 6, 8], groupB: [4] })));
    lines.push(`clean ${describe(rankBiserial({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rankBiserial({ name: "main", op: "configure", groupA: [1, 4, 6, 8], groupB: [4, 7, 8, 10] })));
    const g = gate({ question: "finish rank-biserial?" });
    const status = rankBiserial({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
