// wald-test trap test workflow (PM 2026-12-25e slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  waldTest,
  type WaldTestResult,
  type WaldTestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WaldTestInput { mode: string; label: string }
export interface WaldTestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WaldTestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WaldTestInput,
): WaldTestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(waldTest({ name: "main", op: "configure", estimate: 1.8, nullvalue: 1, standarderror: 0.4 })));
    lines.push(describe(waldTest({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(waldTest({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(waldTest({ name: "main", op: "configure", estimate: 1.8, nullvalue: 1, standarderror: 0.4 })));
    lines.push(attempt("bad-op", () => waldTest({ name: "main", op: "peek" } as unknown as WaldTestSpec)));
    lines.push(attempt("reconfigure", () => waldTest({ name: "main", op: "configure", estimate: 1.8, nullvalue: 1, standarderror: 0.4 })));
    lines.push(attempt("query-before-configure", () => waldTest({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-estimate", () => waldTest({ name: "other", op: "configure", estimate: "x", nullvalue: 1, standarderror: 0.4 } as unknown as WaldTestSpec)));
    lines.push(attempt("bad-nullvalue", () => waldTest({ name: "other", op: "configure", estimate: 1.8, nullvalue: "x", standarderror: 0.4 } as unknown as WaldTestSpec)));
    lines.push(attempt("bad-standarderror", () => waldTest({ name: "other", op: "configure", estimate: 1.8, nullvalue: 1, standarderror: 0 } as unknown as WaldTestSpec)));
    lines.push(attempt("bad-probe", () => waldTest({ name: "main", op: "query", probe: 0 } as unknown as WaldTestSpec)));
    lines.push(attempt("estimate-on-query", () => waldTest({ name: "main", op: "query", estimate: 1.8, probe: 1 } as unknown as WaldTestSpec)));
    lines.push(attempt("secret-name", () => waldTest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => waldTest({ name: "main", op: "status", password: "x" } as unknown as WaldTestSpec)));
    lines.push(attempt("unknown-field", () => waldTest({ name: "main", op: "status", retries: 3 } as unknown as WaldTestSpec)));
    lines.push(`clean ${describe(waldTest({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(waldTest({ name: "main", op: "configure", estimate: 1.8, nullvalue: 1, standarderror: 0.4 })));
    lines.push(attempt("direct-garbage", () =>
      trap<WaldTestSpec, WaldTestResult>("waldTest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WaldTestSpec, WaldTestResult>("waldTest", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-standarderror", () =>
      trap<WaldTestSpec, WaldTestResult>("waldTest", { name: "other", op: "configure", estimate: 1.8, nullvalue: 1, standarderror: 0 })));
    lines.push(`clean ${describe(waldTest({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(waldTest({ name: "main", op: "configure", estimate: 1.8, nullvalue: 1, standarderror: 0.4 })));
    const g = gate({ question: "finish wald-test?" });
    const status = waldTest({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
