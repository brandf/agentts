// score-test trap test workflow (PM 2026-12-25f slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  scoreTest,
  type ScoreTestResult,
  type ScoreTestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ScoreTestInput { mode: string; label: string }
export interface ScoreTestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ScoreTestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ScoreTestInput,
): ScoreTestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(scoreTest({ name: "main", op: "configure", successes: 60, trials: 100, nullproportion: 0.5 })));
    lines.push(describe(scoreTest({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(scoreTest({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(scoreTest({ name: "main", op: "configure", successes: 60, trials: 100, nullproportion: 0.5 })));
    lines.push(attempt("bad-op", () => scoreTest({ name: "main", op: "peek" } as unknown as ScoreTestSpec)));
    lines.push(attempt("reconfigure", () => scoreTest({ name: "main", op: "configure", successes: 60, trials: 100, nullproportion: 0.5 })));
    lines.push(attempt("query-before-configure", () => scoreTest({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-successes", () => scoreTest({ name: "other", op: "configure", successes: -1, trials: 100, nullproportion: 0.5 } as unknown as ScoreTestSpec)));
    lines.push(attempt("bad-trials", () => scoreTest({ name: "other", op: "configure", successes: 60, trials: 0, nullproportion: 0.5 } as unknown as ScoreTestSpec)));
    lines.push(attempt("bad-nullproportion", () => scoreTest({ name: "other", op: "configure", successes: 60, trials: 100, nullproportion: 2 } as unknown as ScoreTestSpec)));
    lines.push(attempt("bad-probe", () => scoreTest({ name: "main", op: "query", probe: 0 } as unknown as ScoreTestSpec)));
    lines.push(attempt("successes-on-query", () => scoreTest({ name: "main", op: "query", successes: 60, probe: 1 } as unknown as ScoreTestSpec)));
    lines.push(attempt("secret-name", () => scoreTest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => scoreTest({ name: "main", op: "status", password: "x" } as unknown as ScoreTestSpec)));
    lines.push(attempt("unknown-field", () => scoreTest({ name: "main", op: "status", retries: 3 } as unknown as ScoreTestSpec)));
    lines.push(`clean ${describe(scoreTest({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(scoreTest({ name: "main", op: "configure", successes: 60, trials: 100, nullproportion: 0.5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ScoreTestSpec, ScoreTestResult>("scoreTest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ScoreTestSpec, ScoreTestResult>("scoreTest", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-nullproportion", () =>
      trap<ScoreTestSpec, ScoreTestResult>("scoreTest", { name: "other", op: "configure", successes: 60, trials: 100, nullproportion: 2 })));
    lines.push(`clean ${describe(scoreTest({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(scoreTest({ name: "main", op: "configure", successes: 60, trials: 100, nullproportion: 0.5 })));
    const g = gate({ question: "finish score-test?" });
    const status = scoreTest({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
