// linear-programming trap test workflow (PM
// 2026-12-23x slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  linearProgramming,
  type LinearProgrammingResult,
  type LinearProgrammingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LinearProgrammingInput { mode: string; label: string }
export interface LinearProgrammingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LinearProgrammingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LinearProgrammingInput,
): LinearProgrammingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(linearProgramming({ name: "main", op: "configure", cx: 3, cy: 2, constraints: ["1,1,4", "2,1,5"] })));
    lines.push(describe(linearProgramming({ name: "main", op: "solve" })));
    lines.push(describe(linearProgramming({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(linearProgramming({ name: "main", op: "configure", cx: 3, cy: 2, constraints: ["1,1,4", "2,1,5"] })));
    lines.push(attempt("bad-op", () => linearProgramming({ name: "main", op: "peek" } as unknown as LinearProgrammingSpec)));
    lines.push(attempt("reconfigure", () => linearProgramming({ name: "main", op: "configure", cx: 1, cy: 1, constraints: ["1,1,1"] })));
    lines.push(attempt("solve-before-configure", () => linearProgramming({ name: "fresh", op: "solve" })));
    lines.push(attempt("bad-constraint", () => linearProgramming({ name: "other", op: "configure", cx: 1, cy: 1, constraints: ["x"] })));
    lines.push(describe(linearProgramming({ name: "inf", op: "configure", cx: 1, cy: 1, constraints: ["1,1,-1"] })));
    lines.push(attempt("infeasible", () => linearProgramming({ name: "inf", op: "solve" })));
    lines.push(describe(linearProgramming({ name: "unb", op: "configure", cx: 1, cy: 0, constraints: ["-1,0,0"] })));
    lines.push(attempt("unbounded", () => linearProgramming({ name: "unb", op: "solve" })));
    lines.push(attempt("cx-on-solve", () => linearProgramming({ name: "main", op: "solve", cx: 1 })));
    lines.push(attempt("secret-name", () => linearProgramming({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => linearProgramming({ name: "main", op: "status", password: "x" } as unknown as LinearProgrammingSpec)));
    lines.push(attempt("unknown-field", () => linearProgramming({ name: "main", op: "status", retries: 3 } as unknown as LinearProgrammingSpec)));

    lines.push(`clean ${describe(linearProgramming({ name: "main", op: "solve" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(linearProgramming({ name: "main", op: "configure", cx: 3, cy: 2, constraints: ["1,1,4", "2,1,5"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LinearProgrammingSpec, LinearProgrammingResult>("linearProgramming", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LinearProgrammingSpec, LinearProgrammingResult>("linearProgramming", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-constraint", () =>
      trap<LinearProgrammingSpec, LinearProgrammingResult>("linearProgramming", { name: "other", op: "configure", cx: 1, cy: 1, constraints: ["x"] })));
    lines.push(`clean ${describe(linearProgramming({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(linearProgramming({ name: "main", op: "configure", cx: 3, cy: 2, constraints: ["1,1,4", "2,1,5"] })));
    const g = gate({ question: "finish linear-programming?" });
    const status = linearProgramming({ name: "main", op: "solve" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
