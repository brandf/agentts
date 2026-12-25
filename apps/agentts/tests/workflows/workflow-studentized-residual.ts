// studentized-residual trap test workflow (PM 2026-12-25b slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  studentizedResidual,
  type StudentizedResidualResult,
  type StudentizedResidualSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StudentizedResidualInput { mode: string; label: string }
export interface StudentizedResidualOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: StudentizedResidualResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: StudentizedResidualInput,
): StudentizedResidualOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(studentizedResidual({ name: "main", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 })));
    lines.push(describe(studentizedResidual({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(studentizedResidual({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(studentizedResidual({ name: "main", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 })));
    lines.push(attempt("bad-op", () => studentizedResidual({ name: "main", op: "peek" } as unknown as StudentizedResidualSpec)));
    lines.push(attempt("reconfigure", () => studentizedResidual({ name: "main", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 })));
    lines.push(attempt("query-before-configure", () => studentizedResidual({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-residuals", () => studentizedResidual({ name: "other", op: "configure", residuals: [1, -2], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 } as unknown as StudentizedResidualSpec)));
    lines.push(attempt("bad-leverages", () => studentizedResidual({ name: "other", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2], parameters: 2, mse: 8 } as unknown as StudentizedResidualSpec)));
    lines.push(attempt("bad-parameters", () => studentizedResidual({ name: "other", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 0, mse: 8 } as unknown as StudentizedResidualSpec)));
    lines.push(attempt("bad-mse", () => studentizedResidual({ name: "other", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 0 } as unknown as StudentizedResidualSpec)));
    lines.push(attempt("bad-probe", () => studentizedResidual({ name: "main", op: "query", probe: 0 } as unknown as StudentizedResidualSpec)));
    lines.push(attempt("residuals-on-query", () => studentizedResidual({ name: "main", op: "query", residuals: [1, -2, 3, 0.5, -1], probe: 1 } as unknown as StudentizedResidualSpec)));
    lines.push(attempt("secret-name", () => studentizedResidual({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => studentizedResidual({ name: "main", op: "status", password: "x" } as unknown as StudentizedResidualSpec)));
    lines.push(attempt("unknown-field", () => studentizedResidual({ name: "main", op: "status", retries: 3 } as unknown as StudentizedResidualSpec)));
    lines.push(`clean ${describe(studentizedResidual({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(studentizedResidual({ name: "main", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 })));
    lines.push(attempt("direct-garbage", () =>
      trap<StudentizedResidualSpec, StudentizedResidualResult>("studentizedResidual", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StudentizedResidualSpec, StudentizedResidualResult>("studentizedResidual", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-mse", () =>
      trap<StudentizedResidualSpec, StudentizedResidualResult>("studentizedResidual", { name: "other", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 0 })));
    lines.push(`clean ${describe(studentizedResidual({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(studentizedResidual({ name: "main", op: "configure", residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 })));
    const g = gate({ question: "finish studentized-residual?" });
    const status = studentizedResidual({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
