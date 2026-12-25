// begg-test trap test workflow (PM 2026-12-25h slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  beggTest,
  type BeggTestResult,
  type BeggTestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BeggTestInput { mode: string; label: string }
export interface BeggTestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BeggTestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BeggTestInput,
): BeggTestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(beggTest({ name: "main", op: "configure", effects: [0.5, 0.9, 0.2, 1.4, 0.7], variances: [0.01, 0.04, 0.09, 0.25, 0.0625] })));
    lines.push(describe(beggTest({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(beggTest({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(beggTest({ name: "main", op: "configure", effects: [0.5, 0.9, 0.2, 1.4, 0.7], variances: [0.01, 0.04, 0.09, 0.25, 0.0625] })));
    lines.push(attempt("bad-op", () => beggTest({ name: "main", op: "peek" } as unknown as BeggTestSpec)));
    lines.push(attempt("reconfigure", () => beggTest({ name: "main", op: "configure", effects: [0.5, 0.9, 0.2, 1.4, 0.7], variances: [0.01, 0.04, 0.09, 0.25, 0.0625] })));
    lines.push(attempt("query-before-configure", () => beggTest({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-effects", () => beggTest({ name: "other", op: "configure", effects: [0.5], variances: [0.01, 0.04, 0.09, 0.25, 0.0625] } as unknown as BeggTestSpec)));
    lines.push(attempt("bad-variances", () => beggTest({ name: "other", op: "configure", effects: [0.5, 0.9, 0.2, 1.4, 0.7], variances: [0.01] } as unknown as BeggTestSpec)));
    lines.push(attempt("bad-probe", () => beggTest({ name: "main", op: "query", probe: 0 } as unknown as BeggTestSpec)));
    lines.push(attempt("effects-on-query", () => beggTest({ name: "main", op: "query", effects: [0.5, 0.9, 0.2, 1.4, 0.7], probe: 1 } as unknown as BeggTestSpec)));
    lines.push(attempt("secret-name", () => beggTest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => beggTest({ name: "main", op: "status", password: "x" } as unknown as BeggTestSpec)));
    lines.push(attempt("unknown-field", () => beggTest({ name: "main", op: "status", retries: 3 } as unknown as BeggTestSpec)));
    lines.push(`clean ${describe(beggTest({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(beggTest({ name: "main", op: "configure", effects: [0.5, 0.9, 0.2, 1.4, 0.7], variances: [0.01, 0.04, 0.09, 0.25, 0.0625] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BeggTestSpec, BeggTestResult>("beggTest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BeggTestSpec, BeggTestResult>("beggTest", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-variances", () =>
      trap<BeggTestSpec, BeggTestResult>("beggTest", { name: "other", op: "configure", effects: [0.5, 0.9, 0.2, 1.4, 0.7], variances: [0.01] })));
    lines.push(`clean ${describe(beggTest({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(beggTest({ name: "main", op: "configure", effects: [0.5, 0.9, 0.2, 1.4, 0.7], variances: [0.01, 0.04, 0.09, 0.25, 0.0625] })));
    const g = gate({ question: "finish begg-test?" });
    const status = beggTest({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
