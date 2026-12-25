// runs-test trap test workflow (PM 2026-12-24u slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  runsTest,
  type RunsTestResult,
  type RunsTestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RunsTestInput { mode: string; label: string }
export interface RunsTestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RunsTestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RunsTestInput,
): RunsTestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(runsTest({ name: "main", op: "configure", sequence: [0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1], alpha: 0.05 })));
    lines.push(describe(runsTest({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(runsTest({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(runsTest({ name: "main", op: "configure", sequence: [0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => runsTest({ name: "main", op: "peek" } as unknown as RunsTestSpec)));
    lines.push(attempt("reconfigure", () => runsTest({ name: "main", op: "configure", sequence: [0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => runsTest({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sequence", () => runsTest({ name: "other", op: "configure", sequence: [0, 0, 2, 1], alpha: 0.05 } as unknown as RunsTestSpec)));
    lines.push(attempt("bad-alpha", () => runsTest({ name: "other", op: "configure", sequence: [0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1], alpha: 0 } as unknown as RunsTestSpec)));
    lines.push(attempt("bad-probe", () => runsTest({ name: "main", op: "query", probe: 0 } as unknown as RunsTestSpec)));
    lines.push(attempt("sequence-on-query", () => runsTest({ name: "main", op: "query", sequence: [0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1], probe: 1 } as unknown as RunsTestSpec)));
    lines.push(attempt("secret-name", () => runsTest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => runsTest({ name: "main", op: "status", password: "x" } as unknown as RunsTestSpec)));
    lines.push(attempt("unknown-field", () => runsTest({ name: "main", op: "status", retries: 3 } as unknown as RunsTestSpec)));
    lines.push(`clean ${describe(runsTest({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(runsTest({ name: "main", op: "configure", sequence: [0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<RunsTestSpec, RunsTestResult>("runsTest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RunsTestSpec, RunsTestResult>("runsTest", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<RunsTestSpec, RunsTestResult>("runsTest", { name: "other", op: "configure", sequence: [0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1], alpha: 0 })));
    lines.push(`clean ${describe(runsTest({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(runsTest({ name: "main", op: "configure", sequence: [0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1], alpha: 0.05 })));
    const g = gate({ question: "finish runs-test?" });
    const status = runsTest({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
