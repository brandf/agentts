// student-t-test trap test workflow (PM 2026-12-24u slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  studentTTest,
  type StudentTTestResult,
  type StudentTTestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StudentTTestInput { mode: string; label: string }
export interface StudentTTestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: StudentTTestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: StudentTTestInput,
): StudentTTestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(studentTTest({ name: "main", op: "configure", first: [2, 4, 4, 6, 8], second: [1, 2, 3, 4, 5], alpha: 0.05 })));
    lines.push(describe(studentTTest({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(studentTTest({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(studentTTest({ name: "main", op: "configure", first: [2, 4, 4, 6, 8], second: [1, 2, 3, 4, 5], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => studentTTest({ name: "main", op: "peek" } as unknown as StudentTTestSpec)));
    lines.push(attempt("reconfigure", () => studentTTest({ name: "main", op: "configure", first: [2, 4, 4, 6, 8], second: [1, 2, 3, 4, 5], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => studentTTest({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-first", () => studentTTest({ name: "other", op: "configure", first: [2], second: [1, 2, 3, 4, 5], alpha: 0.05 } as unknown as StudentTTestSpec)));
    lines.push(attempt("bad-second", () => studentTTest({ name: "other", op: "configure", first: [2, 4, 4, 6, 8], second: [1], alpha: 0.05 } as unknown as StudentTTestSpec)));
    lines.push(attempt("bad-alpha", () => studentTTest({ name: "other", op: "configure", first: [2, 4, 4, 6, 8], second: [1, 2, 3, 4, 5], alpha: 0 } as unknown as StudentTTestSpec)));
    lines.push(attempt("bad-probe", () => studentTTest({ name: "main", op: "query", probe: 0 } as unknown as StudentTTestSpec)));
    lines.push(attempt("first-on-query", () => studentTTest({ name: "main", op: "query", first: [2, 4, 4, 6, 8], probe: 1 } as unknown as StudentTTestSpec)));
    lines.push(attempt("secret-name", () => studentTTest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => studentTTest({ name: "main", op: "status", password: "x" } as unknown as StudentTTestSpec)));
    lines.push(attempt("unknown-field", () => studentTTest({ name: "main", op: "status", retries: 3 } as unknown as StudentTTestSpec)));
    lines.push(`clean ${describe(studentTTest({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(studentTTest({ name: "main", op: "configure", first: [2, 4, 4, 6, 8], second: [1, 2, 3, 4, 5], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<StudentTTestSpec, StudentTTestResult>("studentTTest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StudentTTestSpec, StudentTTestResult>("studentTTest", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<StudentTTestSpec, StudentTTestResult>("studentTTest", { name: "other", op: "configure", first: [2, 4, 4, 6, 8], second: [1, 2, 3, 4, 5], alpha: 0 })));
    lines.push(`clean ${describe(studentTTest({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(studentTTest({ name: "main", op: "configure", first: [2, 4, 4, 6, 8], second: [1, 2, 3, 4, 5], alpha: 0.05 })));
    const g = gate({ question: "finish student-t-test?" });
    const status = studentTTest({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
