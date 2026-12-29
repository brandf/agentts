// minimum-track-record-length trap test workflow (sequence 2026-12-29b slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  minimumTrackRecordLength,
  type MinimumTrackRecordLengthResult,
  type MinimumTrackRecordLengthSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MinimumTrackRecordLengthInput { mode: string; label: string }
export interface MinimumTrackRecordLengthOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MinimumTrackRecordLengthResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MinimumTrackRecordLengthInput,
): MinimumTrackRecordLengthOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(minimumTrackRecordLength({ name: "main", op: "configure", mintrlfigures: [1, 0.5, 1, 5, 2] })));
    lines.push(describe(minimumTrackRecordLength({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(minimumTrackRecordLength({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(minimumTrackRecordLength({ name: "main", op: "configure", mintrlfigures: [1, 0.5, 1, 5, 2] })));
    lines.push(attempt("bad-op", () => minimumTrackRecordLength({ name: "main", op: "peek" } as unknown as MinimumTrackRecordLengthSpec)));
    lines.push(attempt("reconfigure", () => minimumTrackRecordLength({ name: "main", op: "configure", mintrlfigures: [1, 0.5, 1, 5, 2] })));
    lines.push(attempt("query-before-configure", () => minimumTrackRecordLength({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-mintrlfigures", () => minimumTrackRecordLength({ name: "other", op: "configure", mintrlfigures: [] } as unknown as MinimumTrackRecordLengthSpec)));
    lines.push(attempt("bad-probe", () => minimumTrackRecordLength({ name: "main", op: "query", probe: 0 } as unknown as MinimumTrackRecordLengthSpec)));
    lines.push(attempt("mintrlfigures-on-query", () => minimumTrackRecordLength({ name: "main", op: "query", mintrlfigures: [1, 0.5, 1, 5, 2], probe: 1 } as unknown as MinimumTrackRecordLengthSpec)));
    lines.push(attempt("secret-name", () => minimumTrackRecordLength({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => minimumTrackRecordLength({ name: "main", op: "status", password: "x" } as unknown as MinimumTrackRecordLengthSpec)));
    lines.push(attempt("unknown-field", () => minimumTrackRecordLength({ name: "main", op: "status", retries: 3 } as unknown as MinimumTrackRecordLengthSpec)));
    lines.push(`clean ${describe(minimumTrackRecordLength({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(minimumTrackRecordLength({ name: "main", op: "configure", mintrlfigures: [1, 0.5, 1, 5, 2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MinimumTrackRecordLengthSpec, MinimumTrackRecordLengthResult>("minimumTrackRecordLength", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MinimumTrackRecordLengthSpec, MinimumTrackRecordLengthResult>("minimumTrackRecordLength", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-mintrlfigures", () =>
      trap<MinimumTrackRecordLengthSpec, MinimumTrackRecordLengthResult>("minimumTrackRecordLength", { name: "other", op: "configure", mintrlfigures: [] })));
    lines.push(`clean ${describe(minimumTrackRecordLength({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(minimumTrackRecordLength({ name: "main", op: "configure", mintrlfigures: [1, 0.5, 1, 5, 2] })));
    const g = gate({ question: "finish minimum-track-record-length?" });
    const status = minimumTrackRecordLength({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
