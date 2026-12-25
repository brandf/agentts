// welch-t-test trap test workflow (PM 2026-12-25d slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  welchTTest,
  type WelchTTestResult,
  type WelchTTestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WelchTTestInput { mode: string; label: string }
export interface WelchTTestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WelchTTestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WelchTTestInput,
): WelchTTestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(welchTTest({ name: "main", op: "configure", mean1: 10, mean2: 8, variance1: 4, variance2: 9, size1: 12, size2: 15 })));
    lines.push(describe(welchTTest({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(welchTTest({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(welchTTest({ name: "main", op: "configure", mean1: 10, mean2: 8, variance1: 4, variance2: 9, size1: 12, size2: 15 })));
    lines.push(attempt("bad-op", () => welchTTest({ name: "main", op: "peek" } as unknown as WelchTTestSpec)));
    lines.push(attempt("reconfigure", () => welchTTest({ name: "main", op: "configure", mean1: 10, mean2: 8, variance1: 4, variance2: 9, size1: 12, size2: 15 })));
    lines.push(attempt("query-before-configure", () => welchTTest({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-mean1", () => welchTTest({ name: "other", op: "configure", mean1: "x", mean2: 8, variance1: 4, variance2: 9, size1: 12, size2: 15 } as unknown as WelchTTestSpec)));
    lines.push(attempt("bad-mean2", () => welchTTest({ name: "other", op: "configure", mean1: 10, mean2: "x", variance1: 4, variance2: 9, size1: 12, size2: 15 } as unknown as WelchTTestSpec)));
    lines.push(attempt("bad-variance1", () => welchTTest({ name: "other", op: "configure", mean1: 10, mean2: 8, variance1: 0, variance2: 9, size1: 12, size2: 15 } as unknown as WelchTTestSpec)));
    lines.push(attempt("bad-variance2", () => welchTTest({ name: "other", op: "configure", mean1: 10, mean2: 8, variance1: 4, variance2: 0, size1: 12, size2: 15 } as unknown as WelchTTestSpec)));
    lines.push(attempt("bad-size1", () => welchTTest({ name: "other", op: "configure", mean1: 10, mean2: 8, variance1: 4, variance2: 9, size1: 1, size2: 15 } as unknown as WelchTTestSpec)));
    lines.push(attempt("bad-size2", () => welchTTest({ name: "other", op: "configure", mean1: 10, mean2: 8, variance1: 4, variance2: 9, size1: 12, size2: 1 } as unknown as WelchTTestSpec)));
    lines.push(attempt("bad-probe", () => welchTTest({ name: "main", op: "query", probe: 0 } as unknown as WelchTTestSpec)));
    lines.push(attempt("mean1-on-query", () => welchTTest({ name: "main", op: "query", mean1: 10, probe: 1 } as unknown as WelchTTestSpec)));
    lines.push(attempt("secret-name", () => welchTTest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => welchTTest({ name: "main", op: "status", password: "x" } as unknown as WelchTTestSpec)));
    lines.push(attempt("unknown-field", () => welchTTest({ name: "main", op: "status", retries: 3 } as unknown as WelchTTestSpec)));
    lines.push(`clean ${describe(welchTTest({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(welchTTest({ name: "main", op: "configure", mean1: 10, mean2: 8, variance1: 4, variance2: 9, size1: 12, size2: 15 })));
    lines.push(attempt("direct-garbage", () =>
      trap<WelchTTestSpec, WelchTTestResult>("welchTTest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WelchTTestSpec, WelchTTestResult>("welchTTest", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-size2", () =>
      trap<WelchTTestSpec, WelchTTestResult>("welchTTest", { name: "other", op: "configure", mean1: 10, mean2: 8, variance1: 4, variance2: 9, size1: 12, size2: 1 })));
    lines.push(`clean ${describe(welchTTest({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(welchTTest({ name: "main", op: "configure", mean1: 10, mean2: 8, variance1: 4, variance2: 9, size1: 12, size2: 15 })));
    const g = gate({ question: "finish welch-t-test?" });
    const status = welchTTest({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
