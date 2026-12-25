// diagnostic-odds-ratio trap test workflow (PM 2026-12-25d slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  diagnosticOddsRatio,
  type DiagnosticOddsRatioResult,
  type DiagnosticOddsRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DiagnosticOddsRatioInput { mode: string; label: string }
export interface DiagnosticOddsRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DiagnosticOddsRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DiagnosticOddsRatioInput,
): DiagnosticOddsRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(diagnosticOddsRatio({ name: "main", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: 5 })));
    lines.push(describe(diagnosticOddsRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(diagnosticOddsRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(diagnosticOddsRatio({ name: "main", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: 5 })));
    lines.push(attempt("bad-op", () => diagnosticOddsRatio({ name: "main", op: "peek" } as unknown as DiagnosticOddsRatioSpec)));
    lines.push(attempt("reconfigure", () => diagnosticOddsRatio({ name: "main", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: 5 })));
    lines.push(attempt("query-before-configure", () => diagnosticOddsRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-truepositives", () => diagnosticOddsRatio({ name: "other", op: "configure", truepositives: -1, falsepositives: 10, truenegatives: 45, falsenegatives: 5 } as unknown as DiagnosticOddsRatioSpec)));
    lines.push(attempt("bad-falsepositives", () => diagnosticOddsRatio({ name: "other", op: "configure", truepositives: 40, falsepositives: -1, truenegatives: 45, falsenegatives: 5 } as unknown as DiagnosticOddsRatioSpec)));
    lines.push(attempt("bad-truenegatives", () => diagnosticOddsRatio({ name: "other", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: -1, falsenegatives: 5 } as unknown as DiagnosticOddsRatioSpec)));
    lines.push(attempt("bad-falsenegatives", () => diagnosticOddsRatio({ name: "other", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: -1 } as unknown as DiagnosticOddsRatioSpec)));
    lines.push(attempt("bad-probe", () => diagnosticOddsRatio({ name: "main", op: "query", probe: 0 } as unknown as DiagnosticOddsRatioSpec)));
    lines.push(attempt("truepositives-on-query", () => diagnosticOddsRatio({ name: "main", op: "query", truepositives: 40, probe: 1 } as unknown as DiagnosticOddsRatioSpec)));
    lines.push(attempt("secret-name", () => diagnosticOddsRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => diagnosticOddsRatio({ name: "main", op: "status", password: "x" } as unknown as DiagnosticOddsRatioSpec)));
    lines.push(attempt("unknown-field", () => diagnosticOddsRatio({ name: "main", op: "status", retries: 3 } as unknown as DiagnosticOddsRatioSpec)));
    lines.push(`clean ${describe(diagnosticOddsRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(diagnosticOddsRatio({ name: "main", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: 5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<DiagnosticOddsRatioSpec, DiagnosticOddsRatioResult>("diagnosticOddsRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DiagnosticOddsRatioSpec, DiagnosticOddsRatioResult>("diagnosticOddsRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-falsenegatives", () =>
      trap<DiagnosticOddsRatioSpec, DiagnosticOddsRatioResult>("diagnosticOddsRatio", { name: "other", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: -1 })));
    lines.push(`clean ${describe(diagnosticOddsRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(diagnosticOddsRatio({ name: "main", op: "configure", truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: 5 })));
    const g = gate({ question: "finish diagnostic-odds-ratio?" });
    const status = diagnosticOddsRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
