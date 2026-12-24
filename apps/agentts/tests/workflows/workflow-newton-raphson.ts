// newton-raphson trap test workflow (PM
// 2026-12-24l slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  newtonRaphson,
  type NewtonRaphsonResult,
  type NewtonRaphsonSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NewtonRaphsonInput { mode: string; label: string }
export interface NewtonRaphsonOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NewtonRaphsonResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NewtonRaphsonInput,
): NewtonRaphsonOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(newtonRaphson({ name: "main", op: "configure", coefficients: [-2, 0, 1], initial: 1, iterations: 3 })));
    lines.push(describe(newtonRaphson({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(newtonRaphson({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(newtonRaphson({ name: "main", op: "configure", coefficients: [-2, 0, 1], initial: 1, iterations: 3 })));
    lines.push(attempt("bad-op", () => newtonRaphson({ name: "main", op: "peek" } as unknown as NewtonRaphsonSpec)));
    lines.push(attempt("reconfigure", () => newtonRaphson({ name: "main", op: "configure", coefficients: [-2, 0, 1], initial: 1, iterations: 3 })));
    lines.push(attempt("query-before-configure", () => newtonRaphson({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-coefficients", () => newtonRaphson({ name: "other", op: "configure", coefficients: [5], initial: 1, iterations: 3 } as unknown as NewtonRaphsonSpec)));
    lines.push(attempt("bad-initial", () => newtonRaphson({ name: "other", op: "configure", coefficients: [-2, 0, 1], initial: "x", iterations: 3 } as unknown as NewtonRaphsonSpec)));
    lines.push(attempt("vanishing-derivative", () => newtonRaphson({ name: "other", op: "configure", coefficients: [0, 0, 1], initial: 0, iterations: 3 } as unknown as NewtonRaphsonSpec)));
    lines.push(attempt("bad-iterations", () => newtonRaphson({ name: "other", op: "configure", coefficients: [-2, 0, 1], initial: 1, iterations: 0 } as unknown as NewtonRaphsonSpec)));
    lines.push(attempt("bad-probe", () => newtonRaphson({ name: "main", op: "query", probe: 0 } as unknown as NewtonRaphsonSpec)));
    lines.push(attempt("coefficients-on-query", () => newtonRaphson({ name: "main", op: "query", coefficients: [-2, 0, 1], probe: 1 } as unknown as NewtonRaphsonSpec)));
    lines.push(attempt("secret-name", () => newtonRaphson({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => newtonRaphson({ name: "main", op: "status", password: "x" } as unknown as NewtonRaphsonSpec)));
    lines.push(attempt("unknown-field", () => newtonRaphson({ name: "main", op: "status", retries: 3 } as unknown as NewtonRaphsonSpec)));
    lines.push(`clean ${describe(newtonRaphson({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(newtonRaphson({ name: "main", op: "configure", coefficients: [-2, 0, 1], initial: 1, iterations: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<NewtonRaphsonSpec, NewtonRaphsonResult>("newtonRaphson", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NewtonRaphsonSpec, NewtonRaphsonResult>("newtonRaphson", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<NewtonRaphsonSpec, NewtonRaphsonResult>("newtonRaphson", { name: "other", op: "configure", coefficients: [-2, 0, 1], initial: 1, iterations: 0 })));
    lines.push(`clean ${describe(newtonRaphson({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(newtonRaphson({ name: "main", op: "configure", coefficients: [-2, 0, 1], initial: 1, iterations: 3 })));
    const g = gate({ question: "finish newton-raphson?" });
    const status = newtonRaphson({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
