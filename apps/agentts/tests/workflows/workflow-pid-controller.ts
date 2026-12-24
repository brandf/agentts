// pid-controller trap test workflow (PM
// 2026-12-24h slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pidController,
  type PidControllerResult,
  type PidControllerSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PidControllerInput { mode: string; label: string }
export interface PidControllerOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PidControllerResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PidControllerInput,
): PidControllerOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pidController({ name: "main", op: "configure", gains: [2, 0.5, 0.1], setpoint: 10, measurements: [6, 7, 8.5, 9.5, 10.2] })));
    lines.push(describe(pidController({ name: "main", op: "query", probe: 3 })));
    lines.push(describe(pidController({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pidController({ name: "main", op: "configure", gains: [2, 0.5, 0.1], setpoint: 10, measurements: [6, 7, 8.5, 9.5, 10.2] })));
    lines.push(attempt("bad-op", () => pidController({ name: "main", op: "peek" } as unknown as PidControllerSpec)));
    lines.push(attempt("reconfigure", () => pidController({ name: "main", op: "configure", gains: [2, 0.5, 0.1], setpoint: 10, measurements: [6, 7, 8.5, 9.5, 10.2] })));
    lines.push(attempt("query-before-configure", () => pidController({ name: "fresh", op: "query", probe: 3 })));
    lines.push(attempt("bad-gains", () => pidController({ name: "other", op: "configure", gains: [1, 2], setpoint: 10, measurements: [6] })));
    lines.push(attempt("bad-setpoint", () => pidController({ name: "other", op: "configure", gains: [2, 0.5, 0.1], setpoint: "x", measurements: [6] } as unknown as PidControllerSpec)));
    lines.push(attempt("bad-measurements", () => pidController({ name: "other", op: "configure", gains: [2, 0.5, 0.1], setpoint: 10, measurements: [] })));
    lines.push(attempt("bad-probe", () => pidController({ name: "main", op: "query", probe: 9 })));
    lines.push(attempt("gains-on-query", () => pidController({ name: "main", op: "query", gains: [2, 0.5, 0.1], probe: 3 })));
    lines.push(attempt("secret-name", () => pidController({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pidController({ name: "main", op: "status", password: "x" } as unknown as PidControllerSpec)));
    lines.push(attempt("unknown-field", () => pidController({ name: "main", op: "status", retries: 3 } as unknown as PidControllerSpec)));
    lines.push(`clean ${describe(pidController({ name: "main", op: "query", probe: 3 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pidController({ name: "main", op: "configure", gains: [2, 0.5, 0.1], setpoint: 10, measurements: [6, 7, 8.5, 9.5, 10.2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PidControllerSpec, PidControllerResult>("pidController", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PidControllerSpec, PidControllerResult>("pidController", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-gains", () =>
      trap<PidControllerSpec, PidControllerResult>("pidController", { name: "other", op: "configure", gains: [1, 2], setpoint: 10, measurements: [6] })));
    lines.push(`clean ${describe(pidController({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pidController({ name: "main", op: "configure", gains: [2, 0.5, 0.1], setpoint: 10, measurements: [6, 7, 8.5, 9.5, 10.2] })));
    const g = gate({ question: "finish pid-controller?" });
    const status = pidController({ name: "main", op: "query", probe: 3 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
