// matthews-correlation trap test workflow (PM 2026-12-25c slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  matthewsCorrelation,
  type MatthewsCorrelationResult,
  type MatthewsCorrelationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MatthewsCorrelationInput { mode: string; label: string }
export interface MatthewsCorrelationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MatthewsCorrelationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MatthewsCorrelationInput,
): MatthewsCorrelationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(matthewsCorrelation({ name: "main", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: 5 })));
    lines.push(describe(matthewsCorrelation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(matthewsCorrelation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(matthewsCorrelation({ name: "main", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: 5 })));
    lines.push(attempt("bad-op", () => matthewsCorrelation({ name: "main", op: "peek" } as unknown as MatthewsCorrelationSpec)));
    lines.push(attempt("reconfigure", () => matthewsCorrelation({ name: "main", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: 5 })));
    lines.push(attempt("query-before-configure", () => matthewsCorrelation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-truepositives", () => matthewsCorrelation({ name: "other", op: "configure", truepositives: -1, falsepositives: 10, truenegatives: 45, falsenegatives: 5 } as unknown as MatthewsCorrelationSpec)));
    lines.push(attempt("bad-falsepositives", () => matthewsCorrelation({ name: "other", op: "configure", truepositives: 40, falsepositives: -1, truenegatives: 45, falsenegatives: 5 } as unknown as MatthewsCorrelationSpec)));
    lines.push(attempt("bad-truenegatives", () => matthewsCorrelation({ name: "other", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: -1, falsenegatives: 5 } as unknown as MatthewsCorrelationSpec)));
    lines.push(attempt("bad-falsenegatives", () => matthewsCorrelation({ name: "other", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: -1 } as unknown as MatthewsCorrelationSpec)));
    lines.push(attempt("bad-probe", () => matthewsCorrelation({ name: "main", op: "query", probe: 0 } as unknown as MatthewsCorrelationSpec)));
    lines.push(attempt("truepositives-on-query", () => matthewsCorrelation({ name: "main", op: "query", truepositives: 40, probe: 1 } as unknown as MatthewsCorrelationSpec)));
    lines.push(attempt("secret-name", () => matthewsCorrelation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => matthewsCorrelation({ name: "main", op: "status", password: "x" } as unknown as MatthewsCorrelationSpec)));
    lines.push(attempt("unknown-field", () => matthewsCorrelation({ name: "main", op: "status", retries: 3 } as unknown as MatthewsCorrelationSpec)));
    lines.push(`clean ${describe(matthewsCorrelation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(matthewsCorrelation({ name: "main", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: 5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MatthewsCorrelationSpec, MatthewsCorrelationResult>("matthewsCorrelation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MatthewsCorrelationSpec, MatthewsCorrelationResult>("matthewsCorrelation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-falsenegatives", () =>
      trap<MatthewsCorrelationSpec, MatthewsCorrelationResult>("matthewsCorrelation", { name: "other", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: -1 })));
    lines.push(`clean ${describe(matthewsCorrelation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(matthewsCorrelation({ name: "main", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: 5 })));
    const g = gate({ question: "finish matthews-correlation?" });
    const status = matthewsCorrelation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
