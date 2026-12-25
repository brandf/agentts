// expected-calibration-error trap test workflow (PM 2026-12-25k slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  expectedCalibrationError,
  type ExpectedCalibrationErrorResult,
  type ExpectedCalibrationErrorSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExpectedCalibrationErrorInput { mode: string; label: string }
export interface ExpectedCalibrationErrorOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExpectedCalibrationErrorResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExpectedCalibrationErrorInput,
): ExpectedCalibrationErrorOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(expectedCalibrationError({ name: "main", op: "configure", probabilities: [0.9, 0.8, 0.7, 0.6, 0.4, 0.3, 0.2, 0.1], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], bins: 4 })));
    lines.push(describe(expectedCalibrationError({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(expectedCalibrationError({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(expectedCalibrationError({ name: "main", op: "configure", probabilities: [0.9, 0.8, 0.7, 0.6, 0.4, 0.3, 0.2, 0.1], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], bins: 4 })));
    lines.push(attempt("bad-op", () => expectedCalibrationError({ name: "main", op: "peek" } as unknown as ExpectedCalibrationErrorSpec)));
    lines.push(attempt("reconfigure", () => expectedCalibrationError({ name: "main", op: "configure", probabilities: [0.9, 0.8, 0.7, 0.6, 0.4, 0.3, 0.2, 0.1], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], bins: 4 })));
    lines.push(attempt("query-before-configure", () => expectedCalibrationError({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-probabilities", () => expectedCalibrationError({ name: "other", op: "configure", probabilities: [0.9], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], bins: 4 } as unknown as ExpectedCalibrationErrorSpec)));
    lines.push(attempt("bad-outcomes", () => expectedCalibrationError({ name: "other", op: "configure", probabilities: [0.9, 0.8, 0.7, 0.6, 0.4, 0.3, 0.2, 0.1], outcomes: [1], bins: 4 } as unknown as ExpectedCalibrationErrorSpec)));
    lines.push(attempt("bad-bins", () => expectedCalibrationError({ name: "other", op: "configure", probabilities: [0.9, 0.8, 0.7, 0.6, 0.4, 0.3, 0.2, 0.1], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], bins: 1 } as unknown as ExpectedCalibrationErrorSpec)));
    lines.push(attempt("bad-probe", () => expectedCalibrationError({ name: "main", op: "query", probe: 0 } as unknown as ExpectedCalibrationErrorSpec)));
    lines.push(attempt("probabilities-on-query", () => expectedCalibrationError({ name: "main", op: "query", probabilities: [0.9, 0.8, 0.7, 0.6, 0.4, 0.3, 0.2, 0.1], probe: 1 } as unknown as ExpectedCalibrationErrorSpec)));
    lines.push(attempt("secret-name", () => expectedCalibrationError({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => expectedCalibrationError({ name: "main", op: "status", password: "x" } as unknown as ExpectedCalibrationErrorSpec)));
    lines.push(attempt("unknown-field", () => expectedCalibrationError({ name: "main", op: "status", retries: 3 } as unknown as ExpectedCalibrationErrorSpec)));
    lines.push(`clean ${describe(expectedCalibrationError({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(expectedCalibrationError({ name: "main", op: "configure", probabilities: [0.9, 0.8, 0.7, 0.6, 0.4, 0.3, 0.2, 0.1], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], bins: 4 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExpectedCalibrationErrorSpec, ExpectedCalibrationErrorResult>("expectedCalibrationError", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExpectedCalibrationErrorSpec, ExpectedCalibrationErrorResult>("expectedCalibrationError", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-bins", () =>
      trap<ExpectedCalibrationErrorSpec, ExpectedCalibrationErrorResult>("expectedCalibrationError", { name: "other", op: "configure", probabilities: [0.9, 0.8, 0.7, 0.6, 0.4, 0.3, 0.2, 0.1], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], bins: 1 })));
    lines.push(`clean ${describe(expectedCalibrationError({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(expectedCalibrationError({ name: "main", op: "configure", probabilities: [0.9, 0.8, 0.7, 0.6, 0.4, 0.3, 0.2, 0.1], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], bins: 4 })));
    const g = gate({ question: "finish expected-calibration-error?" });
    const status = expectedCalibrationError({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
