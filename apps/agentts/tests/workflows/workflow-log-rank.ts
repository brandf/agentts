// log-rank trap test workflow (PM 2026-12-24v slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  logRank,
  type LogRankResult,
  type LogRankSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LogRankInput { mode: string; label: string }
export interface LogRankOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LogRankResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LogRankInput,
): LogRankOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(logRank({ name: "main", op: "configure", times: [1, 2, 3, 4, 2, 3, 4, 5], events: [1, 1, 0, 1, 1, 0, 1, 1], groups: [0, 0, 0, 0, 1, 1, 1, 1], alpha: 0.05 })));
    lines.push(describe(logRank({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(logRank({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(logRank({ name: "main", op: "configure", times: [1, 2, 3, 4, 2, 3, 4, 5], events: [1, 1, 0, 1, 1, 0, 1, 1], groups: [0, 0, 0, 0, 1, 1, 1, 1], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => logRank({ name: "main", op: "peek" } as unknown as LogRankSpec)));
    lines.push(attempt("reconfigure", () => logRank({ name: "main", op: "configure", times: [1, 2, 3, 4, 2, 3, 4, 5], events: [1, 1, 0, 1, 1, 0, 1, 1], groups: [0, 0, 0, 0, 1, 1, 1, 1], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => logRank({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-times", () => logRank({ name: "other", op: "configure", times: [0, 2, 3, 4, 2, 3, 4, 5], events: [1, 1, 0, 1, 1, 0, 1, 1], groups: [0, 0, 0, 0, 1, 1, 1, 1], alpha: 0.05 } as unknown as LogRankSpec)));
    lines.push(attempt("bad-events", () => logRank({ name: "other", op: "configure", times: [1, 2, 3, 4, 2, 3, 4, 5], events: [1, 2, 0, 1, 1, 0, 1, 1], groups: [0, 0, 0, 0, 1, 1, 1, 1], alpha: 0.05 } as unknown as LogRankSpec)));
    lines.push(attempt("bad-groups", () => logRank({ name: "other", op: "configure", times: [1, 2, 3, 4, 2, 3, 4, 5], events: [1, 1, 0, 1, 1, 0, 1, 1], groups: [0, 0, 0, 0, 1, 1, 1, 2], alpha: 0.05 } as unknown as LogRankSpec)));
    lines.push(attempt("bad-alpha", () => logRank({ name: "other", op: "configure", times: [1, 2, 3, 4, 2, 3, 4, 5], events: [1, 1, 0, 1, 1, 0, 1, 1], groups: [0, 0, 0, 0, 1, 1, 1, 1], alpha: 0 } as unknown as LogRankSpec)));
    lines.push(attempt("bad-probe", () => logRank({ name: "main", op: "query", probe: 0 } as unknown as LogRankSpec)));
    lines.push(attempt("times-on-query", () => logRank({ name: "main", op: "query", times: [1, 2, 3, 4, 2, 3, 4, 5], probe: 1 } as unknown as LogRankSpec)));
    lines.push(attempt("secret-name", () => logRank({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => logRank({ name: "main", op: "status", password: "x" } as unknown as LogRankSpec)));
    lines.push(attempt("unknown-field", () => logRank({ name: "main", op: "status", retries: 3 } as unknown as LogRankSpec)));
    lines.push(`clean ${describe(logRank({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(logRank({ name: "main", op: "configure", times: [1, 2, 3, 4, 2, 3, 4, 5], events: [1, 1, 0, 1, 1, 0, 1, 1], groups: [0, 0, 0, 0, 1, 1, 1, 1], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<LogRankSpec, LogRankResult>("logRank", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LogRankSpec, LogRankResult>("logRank", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<LogRankSpec, LogRankResult>("logRank", { name: "other", op: "configure", times: [1, 2, 3, 4, 2, 3, 4, 5], events: [1, 1, 0, 1, 1, 0, 1, 1], groups: [0, 0, 0, 0, 1, 1, 1, 1], alpha: 0 })));
    lines.push(`clean ${describe(logRank({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(logRank({ name: "main", op: "configure", times: [1, 2, 3, 4, 2, 3, 4, 5], events: [1, 1, 0, 1, 1, 0, 1, 1], groups: [0, 0, 0, 0, 1, 1, 1, 1], alpha: 0.05 })));
    const g = gate({ question: "finish log-rank?" });
    const status = logRank({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
